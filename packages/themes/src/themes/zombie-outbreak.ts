import { zombieOutbreakManifest } from '../manifests.js';
import { zombieOutbreakCalendar } from '../calendar.js';
import type { ThemeDefinition } from '../types.js';

export const zombieOutbreakTheme: ThemeDefinition = {
  manifest: zombieOutbreakManifest,
  attributes: {
    player: [
      { key: 'experience', label: '生存经验', integer: true, default: 0, min: 0 },
      { key: 'reputation', label: '声望', integer: true, default: 0, min: 0 },
    ],
    city: [
      { key: 'defense', label: '防御', integer: true, default: 50, min: 0, max: 100 },
      { key: 'ammo', label: '弹药', integer: true, default: 200, min: 0 },
      { key: 'fuel', label: '燃料', integer: true, default: 100, min: 0 },
      { key: 'food', label: '食物', integer: true, default: 300, min: 0 },
      { key: 'infectionRisk', label: '感染风险', unit: '%', integer: true, default: 5, min: 0, max: 100 },
    ],
    unit: [
      { key: 'members', label: '队员', unit: '人', integer: true, default: 12, min: 0 },
      { key: 'morale', label: '士气', integer: true, default: 60, min: 0, max: 100 },
      { key: 'ammo', label: '弹药', integer: true, default: 80, min: 0 },
    ],
    item: [{ key: 'potency', label: '效用', integer: true, default: 50, min: 0, max: 100 }],
  },
  calendar: zombieOutbreakCalendar,
  prompts: {
    version: '0.1.0',
    rules:
      '你是感染爆发后废土世界的回合裁判。资源稀缺、感染扩散、天气与幸存者信任是核心约束：' +
      '不能凭空变出弹药、燃料或药品；外出搜救须消耗补给并承担感染风险；裁定分为 executed、partial、rejected，并给出简洁理由。',
    narration:
      '叙事冷峻、压抑但保留微光，关注物资清点、隔离区动态与人心浮动；不凭空制造救援或奇迹。',
  },
  allowedOperations: [
    'entity.update',
    'attr.set',
    'attr.add',
    'unit.move',
    'ownership.set',
    'item.adjust',
    'entity.create',
    'entity.remove',
  ],
  invariants: ['non_negative_resources', 'infection_risk_bounds_placeholder'],
};
