import { el, clear } from '../dom.js';
import { fetchSnapshotFile, getCachedSnapshotFile } from '../api.js';
import { num } from './parts.js';

const RARITY_ORDER = ['Poor', 'Common', 'Uncommon', 'Rare', 'Epic', 'Legendary'];
const RARITY_SET = new Set(RARITY_ORDER);
const collator = new Intl.Collator();
const fileSortCache = new WeakMap();
const mountedCollections = new WeakMap();
let itemTemplate = null;

function getSortedBucket(file, kind) {
  let cached = fileSortCache.get(file);
  if (!cached) {
    cached = {};
    fileSortCache.set(file, cached);
  }
  if (cached[kind]) return cached[kind];
  const bucket = file[kind];
  const items = bucket[kind];
  const sorted = items.slice().sort((a, b) => collator.compare(a.name, b.name));
  let favorites = 0;
  for (let i = 0; i < sorted.length; i += 1) if (sorted[i].isFavorite) favorites += 1;
  const entry = { sorted, favorites };
  cached[kind] = entry;
  return entry;
}

function getItemTemplate() {
  if (itemTemplate) return itemTemplate;
  const li = document.createElement('li');
  li.className = 'collection-item';
  const name = document.createElement('span');
  name.className = 'collection-name';
  const meta = document.createElement('span');
  meta.className = 'collection-meta';
  li.appendChild(name);
  li.appendChild(meta);
  itemTemplate = li;
  return li;
}

function createItemNode(item) {
  const quality = RARITY_SET.has(item.quality) ? item.quality : null;
  const li = getItemTemplate().cloneNode(true);
  const nameEl = li.firstChild;
  const metaEl = li.lastChild;
  if (quality) {
    const dot = document.createElement('span');
    dot.className = `q-dot q-${quality}`;
    dot.setAttribute('aria-hidden', 'true');
    li.insertBefore(dot, nameEl);
  }
  nameEl.textContent = item.name;
  if (item.isFavorite) {
    const fav = document.createElement('span');
    fav.className = 'fav';
    fav.title = 'Favorite';
    fav.textContent = '★';
    metaEl.appendChild(fav);
  }
  if (typeof item.level === 'number') {
    const lvl = document.createElement('span');
    lvl.textContent = `Lv ${item.level}`;
    metaEl.appendChild(lvl);
  }
  if (quality) {
    const q = document.createElement('span');
    q.textContent = quality;
    metaEl.appendChild(q);
  }
  if (item.isUsable === false) {
    const u = document.createElement('span');
    u.textContent = 'unusable';
    metaEl.appendChild(u);
  }
  return li;
}

export function renderCollectionFilters(container, state, actions) {
  clear(container);
  const index = state.collectionsIndex?.characters || {};
  const keys = Object.keys(index).sort((a, b) => collator.compare(index[a].name, index[b].name));
  if (!keys.length) return;

  const select = el('select', {
    id: 'collection-char', 'aria-label': 'Character', dataset: { fk: 'collection-char' },
    onchange: e => actions.setCollectionKey(e.target.value),
  });
  for (const key of keys) {
    const entry = index[key];
    select.appendChild(el('option', {
      value: key, selected: key === state.collectionKey,
      text: `${entry.name} — ${entry.pets?.total ?? '—'} pets, ${entry.mounts?.total ?? '—'} mounts`,
    }));
  }

  const seg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Collection' });
  for (const [kind, label] of [['pets', 'Pets'], ['mounts', 'Mounts']]) {
    seg.appendChild(el('button', {
      type: 'button', 'aria-pressed': String(state.collectionKind === kind),
      dataset: { fk: `kind:${kind}` }, text: label,
      onclick: () => actions.setCollectionKind(kind),
    }));
  }

  const pills = el('div', { class: 'filter-pills' });
  if (state.collectionKind === 'pets') {
    pills.appendChild(el('button', {
      class: 'pill', type: 'button', 'aria-pressed': String(!state.rarity),
      dataset: { fk: 'rarity:any' }, text: 'Any', onclick: () => actions.setRarity(null),
    }));
    for (const rarity of RARITY_ORDER) {
      pills.appendChild(el('button', {
        class: 'pill', type: 'button', 'aria-pressed': String(state.rarity === rarity),
        dataset: { fk: `rarity:${rarity}` },
        onclick: () => actions.setRarity(state.rarity === rarity ? null : rarity),
      }, el('span', { class: `swatch q-dot q-${rarity}` }), el('span', { text: rarity })));
    }
  }
  pills.appendChild(el('button', {
    class: 'pill', type: 'button', 'aria-pressed': String(state.favoritesOnly),
    dataset: { fk: 'fav' }, text: '★ Favorites', onclick: () => actions.toggleFavorites(),
  }));

  const frag = document.createDocumentFragment();
  frag.appendChild(el('div', { class: 'filter-group' },
    el('span', { class: 'filter-group-label', 'aria-hidden': 'true', text: 'Whose' }),
    el('label', { class: 'select-box' }, select)));
  frag.appendChild(el('div', { class: 'filter-group' },
    el('span', { class: 'filter-group-label', 'aria-hidden': 'true', text: 'Show' }), seg));
  frag.appendChild(el('div', { class: 'filter-group', role: 'group', 'aria-label': state.collectionKind === 'pets' ? 'Rarity' : 'Favorites' },
    el('span', { class: 'filter-group-label', 'aria-hidden': 'true', text: state.collectionKind === 'pets' ? 'Rarity' : 'Only' }), pills));
  container.appendChild(frag);
}

export async function ensureCollection(state, setState) {
  const key = state.collectionKey;
  if (!key || state.collections?.[key] !== undefined) return;
  const { manifest, guild } = state;
  const rel = `collections/${guild}/${key}.json`;
  const cached = getCachedSnapshotFile(manifest, rel);
  if (cached !== undefined) {
    setState({ collections: { ...(state.collections || {}), [key]: cached } });
    return;
  }
  setState({ collections: { ...(state.collections || {}), [key]: null } });
  let file = 'error';
  try {
    file = await fetchSnapshotFile(manifest, rel);
  } catch (_) { }
  if (state.manifest !== manifest || state.guild !== guild) return;
  const current = state.collections || {};
  setState({ collections: { ...current, [key]: file } });
}

function empty(title, hint) {
  return el('div', { class: 'empty-state' },
    el('p', { class: 'empty-title', text: title }),
    hint ? el('p', { class: 'empty-hint', text: hint }) : null);
}

export function renderCollections(container, state) {
  if (!state.collectionsIndex || state.collectionsIndex.slug !== state.guild) {
    clear(container);
    container.appendChild(empty('Loading collections…'));
    return;
  }
  const index = state.collectionsIndex.characters || {};
  if (!Object.keys(index).length) {
    clear(container);
    container.appendChild(empty('No collection data was published for this guild.',
      'Pets and mounts are only fetched for a handful of tracked characters.'));
    return;
  }

  const key = state.collectionKey;
  const entry = index[key];
  const file = state.collections?.[key];

  if (file === undefined || file === null) {
    clear(container);
    container.appendChild(empty('Loading collection…'));
    return;
  }
  if (file === 'error') {
    clear(container);
    container.appendChild(empty(`${entry?.name || 'This character'}’s collection could not be loaded.`,
      'Try again after the next refresh.'));
    return;
  }

  const kind = state.collectionKind;
  const bucket = file[kind];
  if (!bucket || !Array.isArray(bucket[kind])) {
    clear(container);
    container.appendChild(empty(`${entry?.name ? `${entry.name}’s` : 'These'} ${kind} are not in this snapshot.`,
      'The armory did not report them this time. Unknown, not zero.'));
    return;
  }

  const { sorted, favorites } = getSortedBucket(file, kind);
  let containerCache = mountedCollections.get(container);
  if (!containerCache || containerCache.file !== file || containerCache.key !== key) {
    containerCache = { file, key, byKind: {} };
    mountedCollections.set(container, containerCache);
  }
  let mounted = containerCache.byKind[kind];
  if (!mounted) {
    const figures = el('dl', { class: 'figures' });
    const figure = (value, label) => figures.appendChild(el('div', {}, el('dt', { text: label }), el('dd', { text: value })));
    figure(num(bucket.total ?? sorted.length), kind === 'pets' ? 'pets' : 'mounts');
    if (kind === 'pets' && typeof bucket.unique === 'number') figure(num(bucket.unique), 'unique species');
    if (favorites) figure(num(favorites), 'favorites');
    const head = el('div', { class: 'collection-head' },
      el('h3', { class: 'collection-title', text: entry?.name ? `${entry.name}’s ${kind}` : `The ${kind}` }),
      figures,
      file.status === 'carried_forward'
        ? el('p', { class: 'note', text: 'Older data, carried over from an earlier refresh.' })
        : null,
    );
    const grid = el('ul', { class: 'collection-grid' });
    const note = el('p', { class: 'note', text: 'Collections are shared across a Battle.net account, so one player’s characters list the same pets and mounts.' });
    mounted = {
      head, grid, note,
      nodes: new Array(sorted.length),
    };
    containerCache.byKind[kind] = mounted;
  }

  const favOnly = state.favoritesOnly;
  const rarity = kind === 'pets' ? state.rarity : null;
  const frag = document.createDocumentFragment();
  let matchCount = 0;

  for (let i = 0; i < sorted.length; i += 1) {
    const item = sorted[i];
    if (favOnly && !item.isFavorite) continue;
    if (rarity && item.quality !== rarity) continue;
    let node = mounted.nodes[i];
    if (!node) {
      node = createItemNode(item);
      mounted.nodes[i] = node;
    }
    frag.appendChild(node);
    matchCount += 1;
  }

  if (!matchCount) {
    container.replaceChildren(mounted.head, empty(`No ${kind} match these filters.`));
    return;
  }

  mounted.grid.replaceChildren(frag);
  if (mounted.head.parentNode !== container || mounted.grid.parentNode !== container || mounted.note.parentNode !== container) {
    container.replaceChildren(mounted.head, mounted.grid, mounted.note);
  }
}
