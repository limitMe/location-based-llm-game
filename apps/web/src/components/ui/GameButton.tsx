import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import type { ThemePublicManifest } from '@geo/contracts';
import {
  uiAssets,
  uiKitForTheme,
  type GameButtonVariant,
  type UiKit,
} from './assets.js';

export interface GameButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'children'> {
  theme: Pick<ThemePublicManifest, 'id' | 'map'>;
  variant?: GameButtonVariant;
  size?: 'sm' | 'md' | 'lg';
  block?: boolean;
  className?: string;
  children: ReactNode;
}

export function GameButton({
  theme,
  variant = 'neutral',
  size = 'md',
  block = false,
  className = '',
  children,
  type = 'button',
  disabled,
  style,
  ...rest
}: GameButtonProps) {
  const kit: UiKit = uiKitForTheme(theme);
  const assets = uiAssets(kit);
  const vars = {
    '--game-btn-bg': `url(${assets.buttons[variant]})`,
    ...style,
  } as CSSProperties;

  return (
    <button
      {...rest}
      type={type}
      disabled={disabled}
      className={[
        'game-btn',
        `game-btn-${variant}`,
        `game-btn-${size}`,
        `ui-kit-${kit}`,
        block ? 'game-btn-block' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      style={vars}
    >
      <span className="game-btn-label">{children}</span>
    </button>
  );
}
