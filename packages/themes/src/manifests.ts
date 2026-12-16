import type { ThemePublicManifest } from '@geo/contracts';

/**
 * Public theme manifests. This file is safe to ship to browsers: it contains
 * presentation, terminology and attribute labels only — no prompts, no
 * invariants and no server-side validation bounds.
 */

export const threeKingdomsManifest = {
  id: 'three-kingdoms',
  version: '0.1.0',
  name: '三国割据',
  tagline: '汉室倾颓，群雄并起。一纸檄文，可定一州生死。',
  terms: {
    player: '诸侯',
    playerRank: '官爵',
    city: '城池',
    unit: '部队',
    item: '物资',
    capital: '都城',
    trustedDevice: '虎符',
    turn: '回合',
    gameTime: '纪年',
    world: '天下',
  },
  unitTypes: [
    { id: 'leader', label: '主将' },
    { id: 'cavalry', label: '骑兵' },
    { id: 'infantry', label: '步兵' },
    { id: 'archer', label: '弓兵' },
  ],
  rarities: [
    { id: 'common', label: '普通', color: '#8c8375' },
    { id: 'fine', label: '精良', color: '#2f6f68' },
    { id: 'legendary', label: '传世', color: '#a8791f' },
  ],
  attributes: {
    player: [
      { key: 'experience', label: '经验', integer: true },
      { key: 'prestige', label: '声望', integer: true },
    ],
    city: [
      { key: 'defense', label: '城防', integer: true },
      { key: 'food', label: '粮草', integer: true },
      { key: 'order', label: '民心', unit: '%', integer: true },
    ],
    unit: [
      { key: 'troops', label: '兵力', unit: '人', integer: true },
      { key: 'loyalty', label: '忠诚', integer: true },
      { key: 'valor', label: '武力', integer: true },
    ],
    item: [{ key: 'quality', label: '品质', integer: true }],
  },
  map: {
    styleUrl: '/map-styles/three-kingdoms-terrain.json',
    attribution: '地形 © Esri · 边界与水域 © OpenStreetMap contributors · OpenFreeMap',
    skin: 'parchment',
    colors: {
      background: '#efe5d0',
      surface: '#fffaf0',
      ink: '#1d2a26',
      muted: '#6f6a5c',
      accent: '#b5402a',
      line: '#d6c9b1',
      playerColors: ['#9e2b25', '#1f5f5a', '#3e5c8a', '#8a5a1f', '#5e3d78', '#2f6b3a'],
    },
  },
} satisfies ThemePublicManifest;

export const zombieOutbreakManifest = {
  id: 'zombie-outbreak',
  version: '0.1.0',
  name: '余烬据点',
  tagline: '感染爆发后的第零天。围墙之内，才是人间。',
  terms: {
    player: '幸存者领袖',
    playerRank: '据点等级',
    city: '据点',
    unit: '小队',
    item: '物资',
    capital: '总部',
    trustedDevice: '信标',
    turn: '回合',
    gameTime: '爆发历',
    world: '废土',
  },
  unitTypes: [
    { id: 'leader', label: '首领' },
    { id: 'rescue', label: '搜救队' },
    { id: 'militia', label: '民兵' },
    { id: 'engineer', label: '工程组' },
  ],
  rarities: [
    { id: 'common', label: '常见', color: '#8fa39b' },
    { id: 'scarce', label: '稀缺', color: '#d7b35a' },
    { id: 'military', label: '军用', color: '#e0613c' },
  ],
  attributes: {
    player: [
      { key: 'experience', label: '生存经验', integer: true },
      { key: 'reputation', label: '声望', integer: true },
    ],
    city: [
      { key: 'defense', label: '防御', integer: true },
      { key: 'ammo', label: '弹药', integer: true },
      { key: 'fuel', label: '燃料', integer: true },
      { key: 'food', label: '食物', integer: true },
      { key: 'infectionRisk', label: '感染风险', unit: '%', integer: true },
    ],
    unit: [
      { key: 'members', label: '队员', unit: '人', integer: true },
      { key: 'morale', label: '士气', integer: true },
      { key: 'ammo', label: '弹药', integer: true },
    ],
    item: [{ key: 'potency', label: '效用', integer: true }],
  },
  map: {
    styleUrl: '/map-styles/zombie-outbreak-dark.json',
    attribution: '© OpenStreetMap contributors · OpenFreeMap',
    skin: 'night',
    colors: {
      background: '#081415',
      surface: '#0f1e1d',
      ink: '#e7efe9',
      muted: '#8fa39b',
      accent: '#e0613c',
      line: '#27403c',
      playerColors: ['#e0613c', '#48a999', '#d7b35a', '#7e8fd6', '#c96a9b', '#8fbf5a'],
    },
  },
} satisfies ThemePublicManifest;
