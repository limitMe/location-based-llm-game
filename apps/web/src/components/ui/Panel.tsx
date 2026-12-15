import { useId, type CSSProperties, type ReactNode } from 'react';
import type { ThemePublicManifest } from '@geo/contracts';
import { uiAssetsForTheme, uiKitForTheme } from './assets.js';

export interface PanelProps {
  theme: Pick<ThemePublicManifest, 'id' | 'map'>;
  title: ReactNode;
  step?: ReactNode;
  eyebrow?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * In-flow themed panel built from the same sheet texture/top ornament as the
 * bottom sheet UI kit. Unlike MessageBox, it is not a modal dialog.
 */
export function Panel({
  theme,
  title,
  step,
  eyebrow,
  children,
  className = '',
}: PanelProps) {
  const titleId = useId();
  const kit = uiKitForTheme(theme);
  const assets = uiAssetsForTheme(theme);
  const style = { '--ui-panel-texture': `url(${assets.sheetTexture})` } as CSSProperties;

  return (
    <section
      className={['ui-panel', `ui-kit-${kit}`, className].filter(Boolean).join(' ')}
      aria-labelledby={titleId}
    >
      <div className="ui-panel-surface" style={style}>
        <img
          className="ui-panel-top-img"
          src={assets.sheetTop}
          alt=""
          aria-hidden="true"
          draggable={false}
        />
        <header className="ui-panel-header">
          {eyebrow && <p className="ui-panel-eyebrow">{eyebrow}</p>}
          <div className="ui-panel-title-row">
            {step && <span className="ui-panel-step">{step}</span>}
            <h2 id={titleId} className="ui-panel-title">
              {title}
            </h2>
          </div>
        </header>
        <div className="ui-panel-body">{children}</div>
      </div>
    </section>
  );
}
