import { useId, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ThemePublicManifest } from '@geo/contracts';
import { uiAssetsForTheme, uiKitForTheme, type GameButtonVariant } from './assets.js';
import { GameButton } from './GameButton.js';

export interface MessageButton {
  label: ReactNode;
  variant?: GameButtonVariant;
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
}

export interface MessageBoxProps {
  theme: Pick<ThemePublicManifest, 'id' | 'map'>;
  title?: ReactNode;
  children: ReactNode;
  /** 0, 1 or 2 action buttons. Extra entries beyond two are ignored. */
  buttons?: MessageButton[];
  onClose?: () => void;
  closeLabel?: string;
  /** Render as an in-flow themed panel instead of a modal overlay. */
  inline?: boolean;
  className?: string;
}

export function MessageBox({
  theme,
  title,
  children,
  buttons = [],
  onClose,
  closeLabel = '关闭',
  inline = false,
  className = '',
}: MessageBoxProps) {
  const titleId = useId();
  const kit = uiKitForTheme(theme);
  const assets = uiAssetsForTheme(theme);
  const visibleButtons = buttons.slice(0, 2);
  const inlineStyle = inline
    ? ({ '--ui-message-art': `url(${assets.messageBox})` } as CSSProperties)
    : undefined;

  const box = (
    <section
      className={[
        'ui-message-box',
        inline ? 'ui-message-box-inline' : '',
        `ui-kit-${kit}`,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      role={inline ? 'region' : 'dialog'}
      aria-modal={inline ? undefined : true}
      aria-labelledby={titleId}
      style={inlineStyle}
    >
      {!inline && (
        <img
          className="ui-message-box-img"
          src={assets.messageBox}
          alt=""
          aria-hidden="true"
          draggable={false}
        />
      )}
      <h2 id={titleId} className="ui-message-title">
        {title}
      </h2>
      {!inline && onClose && (
        <button
          type="button"
          className="ui-message-close"
          onClick={onClose}
          aria-label={closeLabel}
        />
      )}
      <div className="ui-message-body">{children}</div>
      {visibleButtons.length > 0 && (
        <div
          className={`ui-message-actions ${visibleButtons.length === 1 ? 'is-single' : ''}`}
        >
          {visibleButtons.map((button, index) => (
            <GameButton
              key={index}
              theme={theme}
              variant={button.variant ?? (index === 0 ? 'primary' : 'danger')}
              disabled={button.disabled || button.loading}
              onClick={button.onClick}
              className="ui-message-action-btn"
            >
              {button.loading ? (
                <>
                  <span className="spinner spinner-small" aria-hidden="true" />
                  {button.label}
                </>
              ) : (
                button.label
              )}
            </GameButton>
          ))}
        </div>
      )}
    </section>
  );

  if (inline) return box;

  return createPortal(
    <div
      className="ui-message-overlay"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      {box}
    </div>,
    document.body,
  );
}
