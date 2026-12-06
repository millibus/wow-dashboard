export const DATA_BASE = 'data/v2/';

export const CLASS_COLORS = {
  'Death Knight': '#C41E3A',
  'Demon Hunter': '#A330C9',
  'Druid': '#FF7C0A',
  'Evoker': '#33937F',
  'Hunter': '#AAD372',
  'Mage': '#3FC7EB',
  'Monk': '#00FF98',
  'Paladin': '#F48CBA',
  'Priest': '#FFFFFF',
  'Rogue': '#FFF468',
  'Shaman': '#0070DD',
  'Warlock': '#8788EE',
  'Warrior': '#C69B3A',
};

export const GAMES = ['retail', 'forever'];

export const TABS = [
  { id: 'roster', label: 'Roster' },
  { id: 'leaderboard', label: 'Leaderboard' },
  { id: 'raids', label: 'Raids' },
  { id: 'collections', label: 'Collections' },
];

export const DIFFICULTIES = [
  { key: 'normal', label: 'Normal', short: 'N' },
  { key: 'heroic', label: 'Heroic', short: 'H' },
  { key: 'mythic', label: 'Mythic', short: 'M' },
];

export const FRESHNESS = {
  freshMaxMs: 2 * 3600e3,
  agingMaxMs: 24 * 3600e3,
  alertMaxMs: 7 * 86400e3,
};

export const AUTO_REFRESH = {
  pollMs: 5 * 60e3,
  tickMs: 60e3,
};

export const STAGE = {
  source: { w: 1600, h: 1200 },
  foot: { x: 808, y: 984 },
  hit: { x0: 620, y0: 330, x1: 1000, y1: 992 },
  tiers: [
    { minWidth: 1100, rows: [5, 6], scale: [0.43, 0.34], spacing: 196, lift: 74 },
    { minWidth: 700, rows: [4, 4], scale: [0.4, 0.32], spacing: 172, lift: 64 },
    { minWidth: 0, rows: [3, 2], scale: [0.3, 0.24], spacing: 118, lift: 46 },
  ],
};

export const SHEET_CROP = { x: 440, y: 205, w: 690, h: 810 };

export function classColor(className) {
  return CLASS_COLORS[className] || '#9a917f';
}

export function ownerLabel(manifest, ownerId) {
  if (!ownerId) return null;
  const cfg = manifest?.config || {};
  let label = null;
  if (cfg.ownerLabels && typeof cfg.ownerLabels === 'object') label = cfg.ownerLabels[ownerId];
  if (!label && Array.isArray(cfg.owners)) {
    const entry = cfg.owners.find(o => o && typeof o === 'object' && o.id === ownerId);
    label = entry?.label || entry?.name || null;
  }
  if (typeof label !== 'string') return null;
  label = label.trim();
  if (!label || label === ownerId || /^user\d+$/i.test(label)) return null;
  return label;
}

export function levelCap(manifest) {
  const cap = manifest?.config?.levelCap;
  return Number.isFinite(cap) && cap > 0 ? cap : null;
}
