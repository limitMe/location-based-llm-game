import { useId, type CSSProperties, type ReactNode } from 'react';
import type { ThemePublicManifest } from '@geo/contracts';
import { uiAssetsForTheme, uiKitForTheme, type GameButtonVariant } from './assets.js';
import { GameButton } from './GameButton.js';

export interface SheetButton {
  label: ReactNode;
  variant?: GameButtonVariant;
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
}

export interface BottomSheetProps {
  theme: Pick<ThemePublicManifest, 'id' | 'map'>;
  title: ReactNode;
  eyebrow?: string;
  onClose?: () => void;
  closeLabel?: string;
  /** 0, 1 or 2 footer buttons, pinned above the scrolling sheet body. */
  actions?: SheetButton[];
  children: ReactNode;
  className?: string;
}

export function BottomSheet({
  theme,
  title,
  eyebrow,
  onClose,
  closeLabel = '关闭',
  actions = [],
  children,
  className = '',
}: BottomSheetProps) {
  const titleId = useId();
  const kit = uiKitForTheme(theme);
  const assets = uiAssetsForTheme(theme);
  const visibleActions = actions.slice(0, 2);

  return (
    <div
      className="ui-sheet-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <section
        className={['ui-bottom-sheet', `ui-kit-${kit}`, className].filter(Boolean).join(' ')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div
          className={`ui-sheet-surface ${visibleActions.length > 0 ? 'has-footer' : ''}`}
          style={{ '--ui-sheet-texture': `url(${assets.sheetTexture})` } as CSSProperties}
        >
          <img
            className="ui-sheet-top-img"
            src={assets.sheetTop}
            alt=""
            aria-hidden="true"
            draggable={false}
          />
          <header className="ui-sheet-header">
            <div className="ui-sheet-heading">
              {eyebrow && <p className="ui-sheet-eyebrow">{eyebrow}</p>}
              <h2 id={titleId} className="ui-sheet-title">
                {title}
              </h2>
            </div>
            {onClose && (
              <button
                type="button"
                className="ui-sheet-close"
                onClick={onClose}
                aria-label={closeLabel}
              >
                <img src={assets.close} alt="" aria-hidden="true" draggable={false} />
              </button>
            )}
          </header>
          <div className="ui-sheet-body">{children}</div>
          {visibleActions.length > 0 && (
            <footer className={`ui-sheet-footer ${visibleActions.length === 1 ? 'is-single' : ''}`}>
              {visibleActions.map((action, index) => (
                <GameButton
                  key={index}
                  theme={theme}
                  variant={action.variant ?? (index === 0 ? 'primary' : 'neutral')}
                  disabled={action.disabled || action.loading}
                  onClick={action.onClick}
                  className="ui-sheet-action-btn"
                >
                  {action.loading ? (
                    <>
                      <span className="spinner spinner-small" aria-hidden="true" />
                      {action.label}
                    </>
                  ) : (
                    action.label
                  )}
                </GameButton>
              ))}
            </footer>
          )}
        </div>
      </section>
    </div>
  );
}
