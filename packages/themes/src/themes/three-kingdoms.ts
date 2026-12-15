import { threeKingdomsManifest } from '../manifests.js';
import { threeKingdomsCalendar } from '../calendar.js';
import type { ThemeDefinition } from '../types.js';

export const threeKingdomsTheme: ThemeDefinition = {
  manifest: threeKingdomsManifest,
  attributes: {
    player: [
      { key: 'experience', label: '经验', integer: true, default: 0, min: 0 },
      { key: 'prestige', label: '声望', integer: true, default: 0, min: 0 },
    ],
    city: [
      { key: 'defense', label: '城防', integer: true, default: 100, min: 0, max: 1000 },
      { key: 'food', label: '粮草', integer: true, default: 500, min: 0 },
      { key: 'order', label: '民心', unit: '%', integer: true, default: 60, min: 0, max: 100 },
    ],
    unit: [
      { key: 'troops', label: '兵力', unit: '人', integer: true, default: 1000, min: 0 },
      { key: 'loyalty', label: '忠诚', integer: true, default: 70, min: 0, max: 100 },
      { key: 'valor', label: '武力', integer: true, default: 60, min: 0, max: 100 },
    ],
    item: [{ key: 'quality', label: '品质', integer: true, default: 50, min: 0, max: 100 }],
  },
  calendar: threeKingdomsCalendar,
  prompts: {
    version: '0.1.0',
    rules:
      '你是冷兵器割据时代的回合裁判。世界以城池、补给线、士气与忠诚为根基：不能凭空召唤大军或粮草；' +
      '行军与攻城须考虑兵力、地形、粮草消耗与守军意志；裁定分为 executed、partial、rejected，并给出简洁理由。',
    narration:
      '叙事采用克制的中文文言白话混合风格，围绕城池攻守、外交盟约与民生疾苦展开；不编造未发生的战斗。',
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
  invariants: ['non_negative_resources', 'single_capital_rule_placeholder'],
};
