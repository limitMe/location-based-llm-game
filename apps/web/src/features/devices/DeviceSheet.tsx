import { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Spinner } from '../../components/Screens.js';
import { api, describeError, newIdempotencyKey } from '../../lib/api.js';
import { formatCountdown, formatDateTime } from '../../lib/format.js';
import { handleDeviceRevoked } from '../../session.js';
import { serverNow, useAppStore } from '../../store.js';

export function DeviceSheet({ gameId }: { gameId: string }) {
  const setDeviceSheetOpen = useAppStore((s) => s.setDeviceSheetOpen);
  const currentDeviceId = useAppStore((s) => s.device?.id ?? null);
  const queryClient = useQueryClient();

  const devicesQuery = useQuery({
    queryKey: ['devices', gameId],
    queryFn: () => api.listDevices(gameId),
  });

  const [pairing, setPairing] = useState<{ code: string; expiresAt: number } | null>(null);
  const [creatingPairing, setCreatingPairing] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const close = useCallback(() => setDeviceSheetOpen(false), [setDeviceSheetOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close]);

  const handleCreatePairing = useCallback(async () => {
    if (creatingPairing) return;
    setCreatingPairing(true);
    setMessage(null);
    try {
      const created = await api.createPairing(gameId, {}, newIdempotencyKey('pair'));
      setPairing({ code: created.code, expiresAt: Date.parse(created.expiresAt) });
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setCreatingPairing(false);
    }
  }, [creatingPairing, gameId]);

  const handleRevoke = useCallback(
    async (deviceId: string) => {
      if (revokingId) return;
      setRevokingId(deviceId);
      setMessage(null);
      try {
        await api.revokeDevice(gameId, deviceId);
        const wasSelf = deviceId === useAppStore.getState().device?.id;
        setConfirmId(null);
        setPairing(null);
        void queryClient.invalidateQueries({ queryKey: ['devices', gameId] });
        void queryClient.invalidateQueries({ queryKey: ['snapshot', gameId] });
        if (wasSelf) {
          close();
          await handleDeviceRevoked();
        }
      } catch (error) {
        setMessage(describeError(error));
        setConfirmId(null);
      } finally {
        setRevokingId(null);
      }
    },
    [close, gameId, queryClient, revokingId],
  );

  const devices = devicesQuery.data?.devices ?? [];
  const remainingMs = pairing ? pairing.expiresAt - serverNow() : 0;
  const pairingActive = pairing !== null && remainingMs > 0;
  void tick;

  return (
    <div className="sheet-overlay" onClick={close} role="presentation">
      <section
        className="device-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="device-sheet-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sheet-grabber" aria-hidden="true" />
        <header className="sheet-header">
          <div>
            <p className="sheet-eyebrow">TRUSTED DEVICES</p>
            <h2 id="device-sheet-title">可信设备</h2>
          </div>
          <button type="button" className="sheet-close" onClick={close} aria-label="关闭设备面板">
            ×
          </button>
        </header>

        <div className="sheet-scroll">
          <p className="sheet-copy">
            这些浏览器可以以你的身份进入游戏。添加新浏览器请先生成一次性配对码，再在另一台浏览器输入。
            撤销会立即使该设备的会话与实时连接失效；至少保留一台可信设备。
          </p>

          <section className="sheet-section" aria-labelledby="add-device-title">
            <h3 id="add-device-title">添加新浏览器</h3>
            {pairingActive && pairing ? (
              <>
                <div className="pairing-code-box" role="status" aria-live="polite">
                  <span className="pairing-code-label">一次性配对码</span>
                  <strong className="pairing-code-value">{pairing.code}</strong>
                  <span className="pairing-code-expiry">
                    有效期剩余 <b>{formatCountdown(remainingMs)}</b>，仅可使用一次
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-block"
                  onClick={() => void handleCreatePairing()}
                  disabled={creatingPairing}
                >
                  {creatingPairing ? (
                    <>
                      <Spinner small /> 正在生成…
                    </>
                  ) : (
                    '重新生成配对码'
                  )}
                </button>
              </>
            ) : (
              <>
                {pairing && !pairingActive && (
                  <p className="inline-alert" role="status">
                    配对码已过期，请重新生成。
                  </p>
                )}
                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  onClick={() => void handleCreatePairing()}
                  disabled={creatingPairing}
                >
                  {creatingPairing ? (
                    <>
                      <Spinner small /> 正在生成…
                    </>
                  ) : pairing ? (
                    '重新生成配对码'
                  ) : (
                    '生成配对码'
                  )}
                </button>
              </>
            )}
            <p className="sheet-hint">
              在另一台浏览器完成定位门禁后，于「输入配对码」处填写。配对码默认 10 分钟内有效。
            </p>
          </section>

          <section className="sheet-section" aria-labelledby="device-list-title">
            <h3 id="device-list-title">
              已信任的设备 <span className="sheet-count">{devices.length}</span>
            </h3>

            {message && (
              <p className="inline-alert" role="alert">
                {message}
              </p>
            )}

            {devicesQuery.isPending && (
              <div className="sheet-loading">
                <Spinner small />
                <span>正在读取设备…</span>
              </div>
            )}

            {devicesQuery.isError && (
              <div className="inline-alert" role="alert">
                <span>读取设备列表失败。</span>
                <button type="button" className="text-link" onClick={() => void devicesQuery.refetch()}>
                  重试
                </button>
              </div>
            )}

            {devicesQuery.isSuccess && (
              <ul className="device-list">
                {devices.map((device) => {
                  const isCurrent = device.isCurrent || device.id === currentDeviceId;
                  const isLast = devices.length <= 1;
                  const confirming = confirmId === device.id;
                  const revoking = revokingId === device.id;
                  return (
                    <li key={device.id} className={`device-row ${isCurrent ? 'is-current' : ''}`}>
                      <div className="device-row-head">
                        <div className="device-name-line">
                          <strong>{device.label}</strong>
                          {isCurrent && <em className="tag tag-accent">当前设备</em>}
                        </div>
                        <span className="device-meta">
                          {device.boundVia === 'claim' ? '定位认领' : '配对码绑定'} ·{' '}
                          {formatDateTime(device.boundAt)}
                        </span>
                        <span className="device-meta">
                          最近活跃：{formatDateTime(device.lastSeenAt)}
                        </span>
                      </div>
                      <div className="device-row-actions">
                        {confirming ? (
                          <>
                            <button
                              type="button"
                              className="btn-mini btn-mini-danger"
                              disabled={revoking}
                              onClick={() => void handleRevoke(device.id)}
                            >
                              {revoking ? '撤销中…' : '确认撤销'}
                            </button>
                            <button
                              type="button"
                              className="btn-mini"
                              disabled={revoking}
                              onClick={() => setConfirmId(null)}
                            >
                              取消
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn-mini btn-mini-danger-outline"
                            disabled={isLast || revokingId !== null}
                            title={isLast ? '最后一台可信设备不可撤销' : undefined}
                            onClick={() => {
                              setMessage(null);
                              setConfirmId(device.id);
                            }}
                          >
                            撤销
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {devices.length === 1 && (
              <p className="sheet-hint">当前只有一台可信设备，撤销已被禁用；请先添加新的浏览器。</p>
            )}
          </section>
        </div>
      </section>
    </div>
  );
}
