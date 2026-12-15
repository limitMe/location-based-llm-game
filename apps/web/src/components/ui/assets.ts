import type { ThemePublicManifest } from '@geo/contracts';

import tkAvatarFrame from '../../assets/ui/three-kingdoms/avatar-frame.png';
import tkAvatarPortrait from '../../assets/ui/three-kingdoms/avatar-portrait.png';
import tkTimeFrame from '../../assets/ui/three-kingdoms/time-frame.png';
import tkMessageBox from '../../assets/ui/three-kingdoms/message-box.png';
import tkSheetTop from '../../assets/ui/three-kingdoms/sheet-top.png';
import tkSheetTexture from '../../assets/ui/three-kingdoms/sheet-texture.png';
import tkClose from '../../assets/ui/three-kingdoms/close.png';
import tkBtnPrimary from '../../assets/ui/three-kingdoms/btn-primary.svg';
import tkBtnSecondary from '../../assets/ui/three-kingdoms/btn-secondary.svg';
import tkBtnNeutral from '../../assets/ui/three-kingdoms/btn-neutral.svg';
import tkBtnDanger from '../../assets/ui/three-kingdoms/btn-danger.svg';
import tkMapCity from '../../assets/ui/three-kingdoms/map/city.png';
import tkMapCapital from '../../assets/ui/three-kingdoms/map/capital.png';
import tkMapUnitLeader from '../../assets/ui/three-kingdoms/map/unit-leader.png';
import tkMapUnitCavalry from '../../assets/ui/three-kingdoms/map/unit-cavalry.png';
import tkMapUnitInfantry from '../../assets/ui/three-kingdoms/map/unit-infantry.png';
import tkMapUnitArcher from '../../assets/ui/three-kingdoms/map/unit-archer.png';

import zbAvatarFrame from '../../assets/ui/zombie-outbreak/avatar-frame.png';
import zbAvatarPortrait from '../../assets/ui/zombie-outbreak/avatar-portrait.png';
import zbTimeFrame from '../../assets/ui/zombie-outbreak/time-frame.png';
import zbMessageBox from '../../assets/ui/zombie-outbreak/message-box.png';
import zbSheetTop from '../../assets/ui/zombie-outbreak/sheet-top.png';
import zbSheetTexture from '../../assets/ui/zombie-outbreak/sheet-texture.png';
import zbClose from '../../assets/ui/zombie-outbreak/close.png';
import zbBtnPrimary from '../../assets/ui/zombie-outbreak/btn-primary.svg';
import zbBtnSecondary from '../../assets/ui/zombie-outbreak/btn-secondary.svg';
import zbBtnNeutral from '../../assets/ui/zombie-outbreak/btn-neutral.svg';
import zbBtnDanger from '../../assets/ui/zombie-outbreak/btn-danger.svg';
import zbMapCity from '../../assets/ui/zombie-outbreak/map/city.png';
import zbMapCapital from '../../assets/ui/zombie-outbreak/map/capital.png';
import zbMapUnitLeader from '../../assets/ui/zombie-outbreak/map/unit-leader.png';
import zbMapUnitRescue from '../../assets/ui/zombie-outbreak/map/unit-rescue.png';
import zbMapUnitMilitia from '../../assets/ui/zombie-outbreak/map/unit-militia.png';
import zbMapUnitEngineer from '../../assets/ui/zombie-outbreak/map/unit-engineer.png';

export type UiKit = 'three-kingdoms' | 'zombie-outbreak';
export type GameButtonVariant = 'primary' | 'secondary' | 'neutral' | 'danger';

export interface MapPinAssets {
  city: string;
  capital: string;
  units: Record<string, string>;
}

export interface UiAssets {
  avatarFrame: string;
  avatarPortrait: string;
  timeFrame: string;
  messageBox: string;
  sheetTop: string;
  sheetTexture: string;
  close: string;
  buttons: Record<GameButtonVariant, string>;
  mapPins: MapPinAssets;
}

const UI_ASSETS: Record<UiKit, UiAssets> = {
  'three-kingdoms': {
    avatarFrame: tkAvatarFrame,
    avatarPortrait: tkAvatarPortrait,
    timeFrame: tkTimeFrame,
    messageBox: tkMessageBox,
    sheetTop: tkSheetTop,
    sheetTexture: tkSheetTexture,
    close: tkClose,
    buttons: {
      primary: tkBtnPrimary,
      secondary: tkBtnSecondary,
      neutral: tkBtnNeutral,
      danger: tkBtnDanger,
    },
    mapPins: {
      city: tkMapCity,
      capital: tkMapCapital,
      units: {
        leader: tkMapUnitLeader,
        cavalry: tkMapUnitCavalry,
        infantry: tkMapUnitInfantry,
        archer: tkMapUnitArcher,
      },
    },
  },
  'zombie-outbreak': {
    avatarFrame: zbAvatarFrame,
    avatarPortrait: zbAvatarPortrait,
    timeFrame: zbTimeFrame,
    messageBox: zbMessageBox,
    sheetTop: zbSheetTop,
    sheetTexture: zbSheetTexture,
    close: zbClose,
    buttons: {
      primary: zbBtnPrimary,
      secondary: zbBtnSecondary,
      neutral: zbBtnNeutral,
      danger: zbBtnDanger,
    },
    mapPins: {
      city: zbMapCity,
      capital: zbMapCapital,
      units: {
        leader: zbMapUnitLeader,
        rescue: zbMapUnitRescue,
        militia: zbMapUnitMilitia,
        engineer: zbMapUnitEngineer,
      },
    },
  },
};

export function uiKitForTheme(theme: Pick<ThemePublicManifest, 'id' | 'map'>): UiKit {
  if (theme.id === 'zombie-outbreak' || theme.map.skin === 'night') return 'zombie-outbreak';
  return 'three-kingdoms';
}

export function uiAssetsForTheme(theme: Pick<ThemePublicManifest, 'id' | 'map'>): UiAssets {
  return UI_ASSETS[uiKitForTheme(theme)];
}

export function uiAssets(kit: UiKit): UiAssets {
  return UI_ASSETS[kit];
}
