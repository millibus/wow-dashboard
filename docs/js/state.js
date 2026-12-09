const state = {
  manifest: null,
  game: 'retail',
  guild: null,
  roster: null,
  tab: 'roster',
  search: '',
  sort: 'level',
  scope: 'all',
  owners: new Set(),
  classes: new Set(),
  races: new Set(),
  minLevel: 0,
  filtersOpen: false,
  detailKey: null,
  loadError: null,

  compareMode: false,
  compareKeys: [],

  category: 'ilvl',

  catalog: undefined,
  raids: null,
  tierId: null,
  difficulty: 'normal',

  collectionsIndex: null,
  collectionKey: null,
  collectionKind: 'pets',
  rarity: null,
  favoritesOnly: false,
  collections: {},
};

const listeners = new Set();

export function getState() { return state; }

export function setState(patch) {
  const changed = [];
  for (const [k, v] of Object.entries(patch)) {
    if (state[k] !== v) { state[k] = v; changed.push(k); }
  }
  if (changed.length) for (const fn of listeners) fn(state, changed);
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
