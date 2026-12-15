import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, type PublicGameResponse } from '@geo/contracts';
import { Spinner } from '../../components/Screens.js';
import { api, describeError, newIdempotencyKey } from '../../lib/api.js';
import { formatPairingInput, pairingDigits } from '../../lib/format.js';
import { applyBindingSuccess } from '../../session.js';
import { useAppStore, type GeoFix } from '../../store.js';
import { geolocationErrorCode, requestCurrentFix } from '../location/geolocation.js';

interface OnboardingScreenProps {
  gameId: string;
  publicGame: PublicGameResponse;
}

export function OnboardingScreen({ gameId, publicGame }: OnboardingScreenProps) {
  const { theme, claimPolicy } = publicGame;
  const queryClient = useQueryClient();
  const device = useAppStore((s) => s.device);
  const lastFix = useAppStore((s) => s.lastFix);
  const notice = useAppStore((s) => s.notice);
  const setLastFix = useAppStore((s) => s.setLastFix);
  const dismissNotice = useAppStore((s) => s.dismissNotice);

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

  const attemptClaim = useCallback(
    async (fix: GeoFix) => {
      if (claimingRef.current) return;
      if (fix.accuracy > claimPolicy.maxAccuracyMeters) {
        setClaimMessage(
          `当前定位精度约 ${Math.round(fix.accuracy)} 米，超过 ${claimPolicy.maxAccuracyMeters} 米上限。请到开阔处重新定位后再试。`,
        );
        return;
      }
      if (Date.now() - fix.capturedAt > claimPolicy.maxAgeSeconds * 1000) {
        setClaimMessage('定位结果已过期，请重新获取当前位置。');
        return;
      }
      claimingRef.current = true;
      setClaiming(true);
      setClaimMessage(null);
      try {
        const result = await api.claim(
          gameId,
          {
            location: {
              lat: fix.lat,
              lng: fix.lng,
              accuracy: fix.accuracy,
              capturedAt: new Date(fix.capturedAt).toISOString(),
            },
          },
          newIdempotencyKey('claim'),
        );
        applyBindingSuccess(result.player, result.stateVersion);
        invalidateAfterBinding();
      } catch (error) {
        if (error instanceof ApiError && error.code === 'CLAIM_UNAVAILABLE') {
          // Uniform copy: never reveal whether a fence was hit or nearby.
          setClaimMessage(
            '当前无法通过 GPS 认领。若你已到达指定地点，请到开阔处稍后重试；如果已有可信设备，请在下方输入配对码。',
          );
        } else if (error instanceof ApiError && error.code === 'DEVICE_REVOKED') {
          // Handled globally by the session controller.
        } else {
          setClaimMessage(describeError(error));
        }
      } finally {
        claimingRef.current = false;
        setClaiming(false);
      }
    },
    [claimPolicy.maxAccuracyMeters, claimPolicy.maxAgeSeconds, gameId, invalidateAfterBinding],
  );

  // Auto-attempt once when we already have a fresh, accurate fix from the gate.
  useEffect(() => {
    if (autoTriedRef.current || !lastFix) return;
    const ageMs = Date.now() - lastFix.capturedAt;
    if (ageMs > claimPolicy.maxAgeSeconds * 1000) {
      autoTriedRef.current = true;
      setClaimMessage('当前定位结果已过期，请点击下方按钮重新获取。');
      return;
    }
    if (lastFix.accuracy > claimPolicy.maxAccuracyMeters) {
      autoTriedRef.current = true;
      setClaimMessage(
        `当前定位精度约 ${Math.round(lastFix.accuracy)} 米，需要不超过 ${claimPolicy.maxAccuracyMeters} 米。请到开阔处重新定位后再试。`,
      );
      return;
    }
    autoTriedRef.current = true;
    void attemptClaim(lastFix);
  }, [attemptClaim, claimPolicy.maxAccuracyMeters, claimPolicy.maxAgeSeconds, lastFix]);

  const handleLocateClaim = useCallback(async () => {
    if (locating || claimingRef.current) return;
    autoTriedRef.current = true;
    setLocating(true);
    setClaimMessage(null);
    try {
      const fix = await requestCurrentFix({ timeoutMs: 12_000, maximumAgeMs: 0 });
      setLastFix(fix);
      await attemptClaim(fix);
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
  }, [attemptClaim, locating, setLastFix]);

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

        <section className="onboarding-card" aria-labelledby="claim-card-title">
          <div className="card-head">
            <span className="card-step">01</span>
            <h2 id="claim-card-title">GPS 认领</h2>
          </div>
          <p>
            如果你已到达分配给某位{theme.terms.player}的指定地点，取一次新鲜的高精度定位即可认领。
            每个地点只能被认领一次；之后这台设备离开原地也仍属于该{theme.terms.player}。
          </p>
          <p className="card-hint">
            精度要求 ≤ {claimPolicy.maxAccuracyMeters} 米，定位需在 {claimPolicy.maxAgeSeconds} 秒内取得。
          </p>
          {claimMessage && (
            <p className="inline-alert" role="alert">
              {claimMessage}
            </p>
          )}
          <button
            type="button"
            className="btn btn-primary btn-block"
            disabled={busy}
            onClick={() => void handleLocateClaim()}
          >
            {locating ? (
              <>
                <Spinner small /> 正在获取当前位置…
              </>
            ) : claiming ? (
              <>
                <Spinner small /> 正在尝试认领…
              </>
            ) : (
              '使用当前位置认领'
            )}
          </button>
        </section>

        <div className="onboarding-divider">
          <span>已有可信设备？</span>
        </div>

        <section className="onboarding-card" aria-labelledby="pair-card-title">
          <div className="card-head">
            <span className="card-step">02</span>
            <h2 id="pair-card-title">输入配对码</h2>
          </div>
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
            {pairMessage && (
              <p className="inline-alert" role="alert">
                {pairMessage}
              </p>
            )}
            <button
              type="submit"
              className="btn btn-secondary btn-block"
              disabled={pairingDigits(codeInput).length !== 8 || busy}
            >
              {redeeming ? (
                <>
                  <Spinner small /> 正在绑定…
                </>
              ) : (
                '绑定此浏览器'
              )}
            </button>
          </form>
        </section>

        <p className="onboarding-foot">
          当前浏览器：{device?.label ?? '新设备'} · 设备凭证只保存在本机 IndexedDB，会话令牌只保存在内存中。
        </p>
      </div>
    </main>
  );
}
