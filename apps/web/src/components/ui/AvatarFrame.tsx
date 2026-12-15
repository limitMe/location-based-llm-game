import type { CSSProperties } from 'react';
import type { ThemePublicManifest } from '@geo/contracts';
import { uiAssetsForTheme, uiKitForTheme } from './assets.js';

export interface AvatarFrameProps {
  theme: Pick<ThemePublicManifest, 'id' | 'map'>;
  name: string;
  rankTitle?: string;
  size?: number;
  onClick?: () => void;
  className?: string;
}

export function AvatarFrame({
  theme,
  name,
  rankTitle = '',
  size,
  onClick,
  className = '',
}: AvatarFrameProps) {
  const kit = uiKitForTheme(theme);
  const assets = uiAssetsForTheme(theme);
  const label = `${name}${rankTitle ? ` · ${rankTitle}` : ''}`;
  const style = size ? ({ '--ui-avatar-size': `${size}px` } as CSSProperties) : undefined;
  const content = (
    <>
      <img
        className="ui-avatar-frame-img"
        src={assets.avatarFrame}
        alt=""
        aria-hidden="true"
        draggable={false}
      />
      <span className="ui-avatar-portrait-wrap" aria-hidden="true">
        <img
          className="ui-avatar-portrait"
          src={assets.avatarPortrait}
          alt=""
          draggable={false}
        />
      </span>
    </>
  );
  const classes = ['ui-avatar-frame', `ui-kit-${kit}`, className].filter(Boolean).join(' ');

  if (onClick) {
    return (
      <button
        type="button"
        className={classes}
        style={style}
        onClick={onClick}
        aria-label={`查看${label}`}
      >
        {content}
      </button>
    );
  }
  return (
    <div className={classes} style={style} role="img" aria-label={label}>
      {content}
    </div>
  );
}
