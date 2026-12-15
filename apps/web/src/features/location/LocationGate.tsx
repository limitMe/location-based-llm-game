import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import type { ThemePublicManifest } from '@geo/contracts';
import { Spinner } from '../../components/Screens.js';
import { useAppStore } from '../../store.js';
import {
  geolocationErrorCode,
  getPermissionState,
  isSecureLocationContext,
  permissionsApiSupported,
  requestCurrentFix,
} from './geolocation.js';

interface LocationGateProps {
  theme: ThemePublicManifest;
  children: ReactNode;
}

/**
 * Hard geolocation gate. No map or game content is rendered until the browser
 * confirms geolocation permission. There is no IP-based fallback.
 */
export function LocationGate({ theme, children }: LocationGateProps) {
  const gateStatus = useAppStore((s) => s.gateStatus);
  const gateMessage = useAppStore((s) => s.gateMessage);
  const setGate = useAppStore((s) => s.setGate);
  const setLastFix = useAppStore((s) => s.setLastFix);
  const startedRef = useRef(false);

  const warmFix = useCallback(() => {
    // Bound devices may enter with permission granted but no fix indoors;
    // a background fix only powers "recenter" and possible claim.
    requestCurrentFix({ timeoutMs: 8000, maximumAgeMs: 0 })
      .then((fix) => {
        if (useAppStore.getState().gateStatus === 'granted') setLastFix(fix);
      })
      .catch(() => undefined);
  }, [setLastFix]);

  const check = useCallback(async () => {
    if (!isSecureLocationContext()) {
      setGate('insecure', `当前地址 ${window.location.origin} 不是安全上下文（HTTPS）。`);
      return;
    }
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setGate('unsupported');
      return;
    }
    setGate('checking', '正在确认定位权限…');
    const permission = await getPermissionState();
    if (permission === 'granted') {
      setGate('granted');
      warmFix();
      return;
    }
    if (permission === 'denied') {
      setGate('denied');
      return;
    }
    if (permission === 'prompt') {
      setGate('prompt');
      return;
    }
    // Permissions API unavailable (e.g. Safari): ask the browser directly.
    try {
      const fix = await requestCurrentFix({ timeoutMs: 10_000 });
      if (useAppStore.getState().gateStatus !== 'checking') return;
      setLastFix(fix);
      setGate('granted');
    } catch (error) {
      if (geolocationErrorCode(error) === 1) {
        setGate('denied');
        return;
      }
      const again = await getPermissionState();
      if (again === 'granted') {
        setGate('granted');
        warmFix();
        return;
      }
      if (again === 'denied') {
        setGate('denied');
        return;
      }
      setGate(
        'prompt',
        '未能确认定位权限，或暂时无法获取当前位置。请允许定位后重试；若已授权但室内无信号，可直接进入。',
      );
    }
  }, [setGate, setLastFix, warmFix]);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void check();
  }, [check]);

  const handleAllow = useCallback(async () => {
    setGate('checking', '正在请求定位权限与当前位置…');
    try {
      const fix = await requestCurrentFix({ timeoutMs: 12_000 });
      setLastFix(fix);
      setGate('granted');
    } catch (error) {
      if (geolocationErrorCode(error) === 1) {
        setGate('denied');
        return;
      }
      const permission = await getPermissionState();
      if (permission === 'granted') {
        setGate('granted');
        warmFix();
        return;
      }
      if (permission === 'denied') {
        setGate('denied');
        return;
      }
      setGate(
        'prompt',
        '未能取得当前位置。请到开阔处重试；若你已授权定位，可直接继续。',
      );
    }
  }, [setGate, setLastFix, warmFix]);

  // Safari / iOS has no Permissions API for geolocation: allow an explicit
  // "already authorized, no signal indoors" continue path after a prompt attempt.
  const showNoFixContinue = gateStatus === 'prompt' && !permissionsApiSupported() && Boolean(gateMessage);

  if (gateStatus === 'granted') return <>{children}</>;

  const brand = (
    <div className="screen-brand">
      <span className="screen-brand-dot" aria-hidden="true" />
      <span>{theme.name}</span>
      <span className="screen-brand-version">v{theme.version}</span>
    </div>
  );

  return (
    <main className="themed-screen gate-screen">
      <div className="themed-screen-inner">
        {brand}

        {gateStatus === 'checking' && (
          <>
            <p className="screen-eyebrow">LOCATION GATE</p>
            <h1 className="screen-title">正在确认定位权限</h1>
            <div className="loading-block">
              <Spinner />
              <strong>{gateMessage ?? '正在确认定位权限…'}</strong>
              <p className="screen-muted">地理定位只用于确认你是否到达认领地点，不会持续追踪。</p>
            </div>
          </>
        )}

        {gateStatus === 'prompt' && (
          <>
            <p className="screen-eyebrow">LOCATION GATE</p>
            <h1 className="screen-title">需要你的定位权限</h1>
            <p className="screen-copy">
              进入游戏前必须授权使用定位。定位只用于确认你是否到达分配给你的认领地点；围栏几何永远不会下发到浏览器。
            </p>
            <ul className="screen-list">
              <li>只在你主动认领时上传一次新鲜高精度定位</li>
              <li>不持续追踪，不写入访问日志</li>
              <li>拒绝授权时不会使用 IP 粗定位降级</li>
            </ul>
            {gateMessage && (
              <p className="inline-alert" role="status">
                {gateMessage}
              </p>
            )}
            <button type="button" className="btn btn-primary btn-block" onClick={() => void handleAllow()}>
              允许定位并继续
            </button>
            {showNoFixContinue && (
              <button
                type="button"
                className="btn btn-ghost btn-block"
                onClick={() => {
                  setGate('granted');
                  warmFix();
                }}
              >
                已授权，室内暂无信号，直接进入
              </button>
            )}
          </>
        )}

        {gateStatus === 'denied' && (
          <>
            <p className="screen-eyebrow">LOCATION BLOCKED</p>
            <h1 className="screen-title">定位权限被拒绝</h1>
            <p className="screen-copy">
              没有定位权限就无法进入游戏，我们也不会使用 IP 粗定位替代。请在浏览器设置中允许此站点使用位置，然后重试。
            </p>
            <div className="steps-card">
              <h2>如何重新开启</h2>
              <ol>
                <li>
                  <strong>Chrome / Edge</strong>：点击地址栏左侧的站点图标 → 网站设置 → 位置 → 允许
                </li>
                <li>
                  <strong>Safari / iOS</strong>：点击地址栏的 <code>aA</code> → 网站设置 → 位置 → 允许；或在系统设置中为浏览器开启定位
                </li>
                <li>返回本页，点击下方按钮重新检查</li>
              </ol>
            </div>
            <button type="button" className="btn btn-primary btn-block" onClick={() => void check()}>
              重新检查权限
            </button>
          </>
        )}

        {gateStatus === 'insecure' && (
          <>
            <p className="screen-eyebrow">HTTPS REQUIRED</p>
            <h1 className="screen-title">需要 HTTPS 才能使用定位</h1>
            <p className="screen-copy">
              浏览器只在 HTTPS 页面（或本机开发地址）开放地理定位。请改用 HTTPS 地址访问本游戏。
            </p>
            {gateMessage && <p className="inline-alert">{gateMessage}</p>}
          </>
        )}

        {gateStatus === 'unsupported' && (
          <>
            <p className="screen-eyebrow">UNSUPPORTED</p>
            <h1 className="screen-title">此浏览器不支持地理定位</h1>
            <p className="screen-copy">请更换支持 Geolocation API 的现代移动浏览器后重试。</p>
          </>
        )}
      </div>
    </main>
  );
}
