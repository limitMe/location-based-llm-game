import type { ReactNode } from 'react';
import type { ThemePublicManifest } from '@geo/contracts';

export function RotateOverlay() {
  return (
    <div className="rotate-overlay" role="dialog" aria-label="请竖屏使用">
      <div className="rotate-phone" aria-hidden="true">
        <span />
      </div>
      <strong>请竖屏使用</strong>
      <p>本游戏只支持竖屏触控体验</p>
    </div>
  );
}

export function Spinner({ small = false }: { small?: boolean }) {
  return <span className={small ? 'spinner spinner-small' : 'spinner'} role="progressbar" aria-label="加载中" />;
}

export function SplashScreen() {
  return (
    <div className="plain-screen">
      <RotateOverlay />
      <div className="plain-screen-inner">
        <span className="seal-mark" aria-hidden="true">
          令
        </span>
        <p className="plain-eyebrow">GEO · LLM · TURN</p>
        <h1>一图，一令，一回合。</h1>
        <div className="loading-row">
          <Spinner />
          <span>正在联络游戏世界…</span>
        </div>
      </div>
    </div>
  );
}

export function ConfigMissingScreen() {
  return (
    <div className="plain-screen">
      <RotateOverlay />
      <div className="plain-screen-inner">
        <span className="seal-mark" aria-hidden="true">
          令
        </span>
        <p className="plain-eyebrow">SETUP NEEDED</p>
        <h1>缺少游戏参数</h1>
        <p className="plain-copy">
          请使用带 <code>?game=&lt;gameId&gt;</code> 的地址打开本页面，或在构建时设置{' '}
          <code>VITE_GAME_ID</code>。
        </p>
        <p className="plain-copy plain-copy-muted">
          本地可通过 <code>pnpm db:seed-demo</code> 创建演示局，并复制输出的访问地址。
        </p>
      </div>
    </div>
  );
}

interface ScreenProps {
  theme?: ThemePublicManifest | null;
  eyebrow?: string;
  title: string;
  children?: ReactNode;
}

export function ThemedScreen({ theme, eyebrow, title, children }: ScreenProps) {
  return (
    <main className="themed-screen">
      <div className="themed-screen-inner">
        {theme && (
          <div className="screen-brand">
            <span className="screen-brand-dot" aria-hidden="true" />
            <span>{theme.name}</span>
            <span className="screen-brand-version">v{theme.version}</span>
          </div>
        )}
        {eyebrow && <p className="screen-eyebrow">{eyebrow}</p>}
        <h1 className="screen-title">{title}</h1>
        {children}
      </div>
    </main>
  );
}

export function LoadingScreen({
  theme,
  text,
  sub,
}: {
  theme?: ThemePublicManifest | null;
  text: string;
  sub?: string;
}) {
  return (
    <div className="themed-screen">
      <div className="themed-screen-inner centered">
        {theme && (
          <div className="screen-brand">
            <span className="screen-brand-dot" aria-hidden="true" />
            <span>{theme.name}</span>
          </div>
        )}
        <div className="loading-block">
          <Spinner />
          <strong>{text}</strong>
          {sub && <p className="screen-muted">{sub}</p>}
        </div>
      </div>
    </div>
  );
}

export function FatalScreen({
  theme,
  eyebrow = '出错了',
  title,
  message,
  onRetry,
  retryLabel = '重试',
}: {
  theme?: ThemePublicManifest | null;
  eyebrow?: string;
  title: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <ThemedScreen theme={theme} eyebrow={eyebrow} title={title}>
      <p className="screen-copy">{message}</p>
      {onRetry && (
        <button type="button" className="btn btn-primary btn-block" onClick={onRetry}>
          {retryLabel}
        </button>
      )}
    </ThemedScreen>
  );
}
