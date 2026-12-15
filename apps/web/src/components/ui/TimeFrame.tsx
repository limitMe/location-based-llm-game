import type { ThemePublicManifest } from '@geo/contracts';
import { uiAssetsForTheme, uiKitForTheme } from './assets.js';

export interface TimeFrameProps {
  theme: Pick<ThemePublicManifest, 'id' | 'map'>;
  label: string;
  className?: string;
  title?: string;
}

export function TimeFrame({ theme, label, className = '', title }: TimeFrameProps) {
  const kit = uiKitForTheme(theme);
  const assets = uiAssetsForTheme(theme);
  return (
    <div
      className={['ui-time-frame', `ui-kit-${kit}`, className].filter(Boolean).join(' ')}
      title={title ?? label}
    >
      <img
        className="ui-time-frame-img"
        src={assets.timeFrame}
        alt=""
        aria-hidden="true"
        draggable={false}
      />
      <span className="ui-time-frame-text">{label}</span>
    </div>
  );
}
