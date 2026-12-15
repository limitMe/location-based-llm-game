import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, type PlayerDTO, type PublicGameResponse } from '@geo/contracts';
import { Spinner } from '../../components/Screens.js';
import { GameButton, MessageBox } from '../../components/ui/index.js';
import { api, describeError, newIdempotencyKey } from '../../lib/api.js';
import { formatPairingInput, pairingDigits } from '../../lib/format.js';
import { applyBindingSuccess } from '../../session.js';
import { useAppStore, type GeoFix } from '../../store.js';
import { geolocationErrorCode, requestCurrentFix } from '../location/geolocation.js';

interface OnboardingScreenProps {
  gameId: string;
  publicGame: PublicGameResponse;
}

function locationPayload(fix: GeoFix) {
  return {
    lat: fix.lat,
    lng: fix.lng,
    accuracy: fix.accuracy,
    capturedAt: new Date(fix.capturedAt).toISOString(),
  };
}

export function OnboardingScreen({ gameId, publicGame }: OnboardingScreenProps) {
  const { theme, claimPolicy } = publicGame;
  const queryClient = useQueryClient();
  const device = useAppStore((s) => s.device);
  const lastFix = useAppStore((s) => s.lastFix);
  const notice = useAppStore((s) => s.notice);
  const setLastFix = useAppStore((s) => s.setLastFix);
  const dismissNotice = useAppStore((s) => s.dismissNotice);

  const [candidates, setCandidates] = useState<PlayerDTO[] | null>(null);
  const [selectedPlayerId, setSelectedPlayerId] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [locating, setLocating] = useState(false);
  const [claimMessage, setClaimMessage] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [pairMessage, setPairMessage] = useState<string | null>(null);

  const claimingRef = useRef(false);
  const autoTriedRef = useRef(false);

  const invalidateAfterBinding = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['snapshot', gameId] });
    void queryClient.invalidateQueries({ queryKey: ['devices', gameId] });
  }, [gameId, queryClient]);

  const resolveCandidates = useCallback(
    async (fix: GeoFix, preferredPlayerId: string | null = null): Promise<PlayerDTO[] | null> => {
      if (fix.accuracy > claimPolicy.maxAccuracyMeters) {
        setCandidates(null);
        setSelectedPlayerId(null);
        setClaimMessage(
          `当前定位精度约 ${Math.round(fix.accuracy)} 米，超过 ${claimPolicy.maxAccuracyMeters} 米上限。请到开阔处重新定位后再试。`,
        );
        return null;
      }
      if (Date.now() - fix.capturedAt > claimPolicy.maxAgeSeconds * 1000) {
        setCandidates(null);
        setSelectedPlayerId(null);
        setClaimMessage('定位结果已过期，请重新获取当前位置。');
        return null;
      }
      try {
        const result = await api.getClaimCandidates(gameId, { location: locationPayload(fix) });
        setCandidates(result.candidates);
        setSelectedPlayerId((previous) => {
          const wanted = preferredPlayerId ?? previous;
          if (wanted && result.candidates.some((candidate) => candidate.id === wanted)) return wanted;
          return result.candidates.length === 1 ? result.candidates[0]!.id : null;
        });
        if (result.candidates.length === 0) {
          setClaimMessage(
            `当前位置没有命中任何可认领的${theme.terms.player}身份。请到达指定地点并在开阔处重试。`,
          );
        } else {
          setClaimMessage(null);
        }
        return result.candidates;
      } catch (error) {
        setCandidates(null);
        setSelectedPlayerId(null);
        if (error instanceof ApiError && error.code === 'CLAIM_UNAVAILABLE') {
          setClaimMessage('定位结果不符合认领要求，请重新定位后再试。');
        } else if (error instanceof ApiError && error.code === 'DEVICE_REVOKED') {
          // Handled globally by the session controller.
        } else {
          setClaimMessage(describeError(error));
        }
        return null;
      }
    },
    [claimPolicy.maxAccuracyMeters, claimPolicy.maxAgeSeconds, gameId, theme.terms.player],
  );

  // Look up matching identities once when we already have a fresh fix from the gate.
  useEffect(() => {
    if (autoTriedRef.current || !lastFix) return;
    autoTriedRef.current = true;
    void resolveCandidates(lastFix);
  }, [lastFix, resolveCandidates]);

  const handleLocateClaim = useCallback(async () => {
    if (locating || claimingRef.current) return;
    autoTriedRef.current = true;
    setLocating(true);
    setClaimMessage(null);
    setCandidates(null);
    setSelectedPlayerId(null);
    try {
      const fix = await requestCurrentFix({ timeoutMs: 12_000, maximumAgeMs: 0 });
      setLastFix(fix);
      await resolveCandidates(fix);
    } catch (error) {
      const code = geolocationErrorCode(error);
      if (code === 1) {
        setClaimMessage('定位权限被拒绝。请在浏览器设置中允许此站点使用位置后重试。');
      } else {
        setClaimMessage('未能获取当前位置。请到开阔处重试，并确认系统已开启定位服务。');
      }
    } finally {
      setLocating(false);
    }
  }, [locating, resolveCandidates, setLastFix]);

  const handleConfirmClaim = useCallback(async () => {
    if (!selectedPlayerId || claimingRef.current) return;
    claimingRef.current = true;
    setClaiming(true);
    setClaimMessage(null);
    try {
      let fix = useAppStore.getState().lastFix;
      const maxAgeMs = claimPolicy.maxAgeSeconds * 1000;
      if (!fix || Date.now() - fix.capturedAt > Math.max(0, maxAgeMs - 2_000)) {
        fix = await requestCurrentFix({ timeoutMs: 12_000, maximumAgeMs: 0 });
        setLastFix(fix);
        const refreshed = await resolveCandidates(fix, selectedPlayerId);
        if (!refreshed) return;
        if (!refreshed.some((candidate) => candidate.id === selectedPlayerId)) {
          setClaimMessage('定位已更新，当前位置不再包含所选身份，请重新选择。');
          return;
        }
      }
      const result = await api.claim(
        gameId,
        {
          location: locationPayload(fix),
          playerId: selectedPlayerId,
        },
        newIdempotencyKey('claim'),
      );
      applyBindingSuccess(result.player, result.stateVersion);
      invalidateAfterBinding();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'CLAIM_UNAVAILABLE') {
        setCandidates(null);
        setSelectedPlayerId(null);
        setClaimMessage('该身份当前无法认领，可能已被他人抢先认领或定位已过期。请重新定位后再试。');
      } else if (error instanceof ApiError && error.code === 'DEVICE_REVOKED') {
        // Handled globally by the session controller.
      } else {
        setClaimMessage(describeError(error));
      }
    } finally {
      claimingRef.current = false;
      setClaiming(false);
    }
  }, [
    claimPolicy.maxAgeSeconds,
    gameId,
    invalidateAfterBinding,
    resolveCandidates,
    selectedPlayerId,
    setLastFix,
  ]);

  const handleRedeem = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      if (pairingDigits(codeInput).length !== 8 || redeeming) return;
      setRedeeming(true);
      setPairMessage(null);
      try {
        const result = await api.redeemPairing(
          gameId,
          codeInput,
          newIdempotencyKey('redeem'),
        );
        applyBindingSuccess(result.player, result.stateVersion);
        invalidateAfterBinding();
      } catch (error) {
        if (error instanceof ApiError && error.code === 'PAIRING_CODE_INVALID') {
          setPairMessage('配对码无效、已过期或已被使用。');
        } else if (error instanceof ApiError && error.code === 'DEVICE_ALREADY_BOUND') {
          setPairMessage('此浏览器已绑定到其他玩家，无法再通过配对码切换。');
        } else if (error instanceof ApiError && error.code === 'DEVICE_REVOKED') {
          // Handled globally.
        } else {
          setPairMessage(describeError(error));
        }
      } finally {
        setRedeeming(false);
      }
    },
    [codeInput, gameId, invalidateAfterBinding, redeeming],
  );

  const busy = claiming || locating || redeeming;
  const hasCandidates = Boolean(candidates && candidates.length > 0);
  const selectedPlayer = candidates?.find((candidate) => candidate.id === selectedPlayerId) ?? null;
  const locateLabel = locating
    ? '正在定位并识别身份…'
    : hasCandidates || candidates
      ? '重新定位'
      : '使用当前位置查找身份';
  const activeMessage = claimMessage
    ? { kind: 'claim' as const, text: claimMessage }
    : pairMessage
      ? { kind: 'pair' as const, text: pairMessage }
      : null;
  const closeActiveMessage = () => {
    if (activeMessage?.kind === 'claim') setClaimMessage(null);
    else if (activeMessage?.kind === 'pair') setPairMessage(null);
  };

  return (
    <main className="themed-screen onboarding-screen">
      <div className="themed-screen-inner onboarding-inner">
        <div className="screen-brand">
          <span className="screen-brand-dot" aria-hidden="true" />
          <span>{theme.name}</span>
          <span className="screen-brand-version">v{theme.version}</span>
        </div>

        <p className="screen-eyebrow">{theme.terms.player} · ENTRY</p>
        <h1 className="screen-title">进入{theme.terms.world}</h1>
        <p className="screen-copy screen-lead">{theme.tagline}</p>

        {notice && (
          <div className="notice-banner" role="status">
            <span>{notice}</span>
            <button type="button" aria-label="关闭提示" onClick={dismissNotice}>
              ×
            </button>
          </div>
        )}

        <div className="onboarding-message-wrap">
          <MessageBox inline theme={theme} title="GPS 认领身份" className="onboarding-message-card">
            <p>
              取一次新鲜定位，我们会先根据你所在的位置告诉你可认领的{theme.terms.player}身份。
              如果同时命中多个身份，由你选择认领其中一个；每个身份只能被认领一次。
            </p>
            <p className="card-hint">
              精度要求 ≤ {claimPolicy.maxAccuracyMeters} 米，定位需在 {claimPolicy.maxAgeSeconds} 秒内取得。
            </p>
            {candidates && candidates.length > 0 && (
              <div className="claim-identity-panel">
                <div className="claim-identity-head">
                  <span className="claim-identity-kicker">你的身份</span>
                  <strong>
                    {candidates.length === 1
                      ? `当前位置对应「${candidates[0]!.name}」`
                      : `当前位置命中 ${candidates.length} 个身份`}
                  </strong>
                </div>
                {candidates.length > 1 && (
                  <p className="claim-identity-hint">
                    多位{theme.terms.player}就在附近，请选择你要认领的身份：
                  </p>
                )}
                <div className="claim-candidate-list" role="radiogroup" aria-label="可认领身份">
                  {candidates.map((candidate) => {
                    const checked = candidate.id === selectedPlayerId;
                    return (
                      <button
                        key={candidate.id}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        className={`claim-candidate ${checked ? 'is-selected' : ''}`}
                        disabled={busy}
                        onClick={() => {
                          setSelectedPlayerId(candidate.id);
                          setClaimMessage(null);
                        }}
                      >
                        <span className="claim-candidate-radio" aria-hidden="true" />
                        <span className="claim-candidate-copy">
                          <span className="claim-candidate-name">
                            {candidate.name}
                            {candidate.rankTitle && (
                              <span className="claim-candidate-rank"> · {candidate.rankTitle}</span>
                            )}
                          </span>
                          {candidate.description && (
                            <span className="claim-candidate-desc">{candidate.description}</span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <GameButton
                  theme={theme}
                  variant="primary"
                  block
                  disabled={busy || !selectedPlayer}
                  onClick={() => void handleConfirmClaim()}
                >
                  {claiming ? (
                    <>
                      <Spinner small /> 正在认领身份…
                    </>
                  ) : selectedPlayer ? (
                    `认领「${selectedPlayer.name}」`
                  ) : (
                    '请先选择一个身份'
                  )}
                </GameButton>
              </div>
            )}

            <GameButton
              theme={theme}
              variant={hasCandidates ? 'secondary' : 'primary'}
              block
              disabled={busy}
              onClick={() => void handleLocateClaim()}
            >
              {locating ? (
                <>
                  <Spinner small /> {locateLabel}
                </>
              ) : (
                locateLabel
              )}
            </GameButton>
          </MessageBox>
          <span className="onboarding-step-seal" aria-hidden="true">
            01
          </span>
        </div>

        <div className="onboarding-divider">
          <span>已有可信设备？</span>
        </div>

        <div className="onboarding-message-wrap">
          <MessageBox inline theme={theme} title="输入配对码" className="onboarding-message-card">
            <p>
              在一台已绑定的设备上打开「设备」生成一次性配对码（默认 10 分钟内有效）。
              输入后，这个浏览器会成为同一{theme.terms.player}的新可信设备，不需要位于围栏内。
            </p>
            <form className="pairing-form" onSubmit={(event) => void handleRedeem(event)}>
              <label htmlFor="pairing-code" className="sr-only">
                配对码
              </label>
              <input
                id="pairing-code"
                className="pairing-input"
                value={codeInput}
                onChange={(event) => setCodeInput(formatPairingInput(event.target.value))}
                placeholder="XXXX-XXXX"
                inputMode="text"
                autoCapitalize="characters"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                maxLength={9}
                aria-invalid={pairMessage ? true : undefined}
              />
              <GameButton
                theme={theme}
                type="submit"
                variant="secondary"
                block
                disabled={pairingDigits(codeInput).length !== 8 || busy}
              >
                {redeeming ? (
                  <>
                    <Spinner small /> 正在绑定…
                  </>
                ) : (
                  '绑定此浏览器'
                )}
              </GameButton>
            </form>
          </MessageBox>
          <span className="onboarding-step-seal" aria-hidden="true">
            02
          </span>
        </div>

        <p className="onboarding-foot">
          当前浏览器：{device?.label ?? '新设备'} · 设备凭证只保存在本机 IndexedDB，会话令牌只保存在内存中。
        </p>
      </div>

      {activeMessage && (
        <MessageBox
          theme={theme}
          title={activeMessage.kind === 'claim' ? '认领提示' : '配对提示'}
          onClose={closeActiveMessage}
          closeLabel="关闭消息"
          buttons={[
            {
              label: '知道了',
              variant: 'primary',
              onClick: closeActiveMessage,
            },
          ]}
        >
          <p className="confirm-dialog-copy">{activeMessage.text}</p>
        </MessageBox>
      )}
    </main>
  );
}
