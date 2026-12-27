import { el, clear, safeUrl } from '../dom.js';
import { identityKey } from '../api.js';
import { classColor, levelCap, ownerLabel } from '../config.js';
import { describe, hasProfile, ilvlText, isAtCap, seenText, plural } from './parts.js';

const DEFAULT_ARCHIVE_DAYS = 30;
const collator = new Intl.Collator();
const rosterIndexCache = new WeakMap();
const mountedRosters = new WeakMap();
let cardTemplate = null;

export function archiveDays(manifest) {
  return archiveCutoffMs(manifest) / 86400e3;
}

function archiveCutoffMs(manifest) {
  const days = manifest?.config?.archiveThresholdDays;
  return (Number.isFinite(days) && days > 0 ? days : DEFAULT_ARCHIVE_DAYS) * 86400e3;
}

function rosterAsOf(roster, manifest) {
  const t = Date.parse(roster?.updatedAt || manifest?.publishedAt || '');
  return Number.isFinite(t) ? t : Date.now();
}

function getRosterIndex(roster, manifest) {
  if (!roster) return null;
  const members = roster.members || [];
  const cached = rosterIndexCache.get(roster);
  if (cached && cached.manifest === manifest && cached.len === members.length) return cached;
  const asOf = rosterAsOf(roster, manifest);
  const cutoffMs = archiveCutoffMs(manifest);
  const cap = levelCap(manifest);
  const now = Date.now();
  let activeCount = 0;
  let cappedCount = 0;
  let topLevel = 0;
  const classSet = new Set();
  const raceSet = new Set();
  const ownerSet = new Set();
  const memberByKey = new Map();
  const entryByMember = new WeakMap();
  const entries = new Array(members.length);

  for (let i = 0; i < members.length; i += 1) {
    const m = members[i];
    const lvl = m.level || 0;
    if (lvl > topLevel) topLevel = lvl;
    const active = Boolean(m.lastLogin) && (asOf - m.lastLogin < cutoffMs);
    if (active) activeCount += 1;
    const capped = cap !== null && lvl >= cap;
    if (capped) cappedCount += 1;
    if (m.className) classSet.add(m.className);
    if (m.race) raceSet.add(m.race);
    if (m.owner) ownerSet.add(m.owner);
    const key = identityKey(m);
    memberByKey.set(key, m);
    const searchBlob = `${m.name || ''}\0${m.className || ''}\0${m.spec || ''}\0${m.race || ''}`.toLowerCase();
    const entry = { member: m, key, active, capped, searchBlob };
    entries[i] = entry;
    entryByMember.set(m, entry);
  }

  const classes = [...classSet].sort();
  const races = [...raceSet].sort();
  const owners = [...ownerSet]
    .map(id => [id, ownerLabel(manifest, id)])
    .filter(([, label]) => label)
    .sort((a, b) => collator.compare(a[1], b[1]));

  const index = {
    manifest, len: members.length, asOf, cutoffMs, cap, now,
    activeCount, cappedCount, topLevel, classes, races, owners,
    memberByKey, entryByMember, entries,
  };
  rosterIndexCache.set(roster, index);
  return index;
}

export function getMemberByKey(roster, key) {
  if (!roster || !key) return null;
  const cached = rosterIndexCache.get(roster);
  if (cached && cached.len === (roster.members || []).length) {
    return cached.memberByKey.get(key) || null;
  }
  return (roster.members || []).find(m => identityKey(m) === key) || null;
}

export function isActiveByLogin(member, roster, manifest) {
  if (!member.lastLogin) return false;
  return rosterAsOf(roster, manifest) - member.lastLogin < archiveCutoffMs(manifest);
}

export function filterMembers(state) {
  const roster = state.roster;
  const members = roster?.members || [];
  if (!members.length) return [];
  const index = getRosterIndex(roster, state.manifest);
  const entries = index.entries;
  const q = state.search.trim().toLowerCase();
  const scope = state.scope;
  const checkActive = scope === 'active';
  const checkArchive = scope === 'archive';
  const hasOwners = state.owners.size > 0;
  const hasClasses = state.classes.size > 0;
  const hasRaces = state.races.size > 0;
  const minLevel = state.minLevel || 0;
  const out = [];

  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    if (checkActive && !e.active) continue;
    if (checkArchive && e.active) continue;
    const m = e.member;
    if (hasOwners && !state.owners.has(m.owner)) continue;
    if (hasClasses && !state.classes.has(m.className)) continue;
    if (hasRaces && !state.races.has(m.race)) continue;
    if (minLevel && (m.level || 0) < minLevel) continue;
    if (q && !e.searchBlob.includes(q)) continue;
    out.push(m);
  }
  return out.sort(comparator(state.sort, state.manifest));
}

export function levelOrder(manifest) {
  const cap = levelCap(manifest);
  return (a, b) => (b.level || 0) - (a.level || 0)
    || (cap !== null && (a.level || 0) >= cap && (b.level || 0) >= cap ? (b.ilvl || 0) - (a.ilvl || 0) : 0)
    || (b.lastLogin || 0) - (a.lastLogin || 0)
    || collator.compare(a.name, b.name);
}

function comparator(sort, manifest) {
  const byLevel = levelOrder(manifest);
  switch (sort) {
    case 'name': return (a, b) => collator.compare(a.name, b.name);
    case 'recent': return (a, b) => (b.lastLogin || 0) - (a.lastLogin || 0) || byLevel(a, b);
    case 'class': return (a, b) =>
      (a.className ? 0 : 1) - (b.className ? 0 : 1)
      || collator.compare(a.className || '', b.className || '') || byLevel(a, b);
    case 'rank': return (a, b) => (a.rank ?? 99) - (b.rank ?? 99) || byLevel(a, b);
    default: return byLevel;
  }
}

function strong(text) { return el('b', { text: String(text) }); }

export function renderLead(container, state) {
  clear(container);
  const members = state.roster?.members || [];
  if (!members.length) return;
  const index = getRosterIndex(state.roster, state.manifest);
  const days = archiveDays(state.manifest);
  const cap = index.cap;
  const active = index.activeCount;
  const p = el('p', { class: 'lead-line' });
  p.append(strong(members.length), ` ${members.length === 1 ? 'character' : 'characters'}. `);
  if (active) p.append(strong(active), ` seen in the last ${days} days`);
  else p.append(`Nobody seen in the last ${days} days`);
  if (cap !== null) {
    if (index.cappedCount) {
      p.append(', ', strong(index.cappedCount), ` at level ${cap}.`);
    } else {
      p.append('. Highest level so far: ', strong(index.topLevel), ` of ${cap}.`);
    }
  } else {
    p.append('.');
  }
  container.appendChild(p);
}

function pill(label, pressed, onToggle, { swatch = null, fk } = {}) {
  const children = [];
  if (swatch) children.push(el('span', { class: 'swatch', style: { '--class-color': swatch } }));
  children.push(el('span', { text: label }));
  return el('button', {
    class: 'pill', type: 'button', 'aria-pressed': String(pressed),
    dataset: fk ? { fk } : {}, onclick: onToggle,
  }, ...children);
}

function group(label, ...children) {
  return el('div', { class: 'filter-group', role: 'group', 'aria-label': label },
    el('span', { class: 'filter-group-label', 'aria-hidden': 'true', text: label }),
    el('div', { class: 'filter-pills' }, ...children),
  );
}

export function activeFilterCount(state) {
  return state.owners.size + state.classes.size + state.races.size + (state.minLevel ? 1 : 0);
}

export function renderFilters(container, state, actions) {
  clear(container);
  const members = state.roster?.members || [];
  if (!members.length) return;
  const index = getRosterIndex(state.roster, state.manifest);

  const days = archiveDays(state.manifest);
  const activeCount = index.activeCount;
  const scopes = [
    ['all', 'Everyone', 'Everyone', members.length],
    ['active', `Seen in ${days} days`, 'Seen lately', activeCount],
    ['archive', 'Away longer', 'Away', members.length - activeCount],
  ];
  const scopeRow = el('div', { class: 'scope-tabs', role: 'group', 'aria-label': 'Who to show' });
  for (const [scope, label, short, count] of scopes) {
    scopeRow.appendChild(el('button', {
      class: 'scope-tab', type: 'button', 'aria-pressed': String(state.scope === scope),
      dataset: { fk: `scope:${scope}` },
      onclick: () => actions.setScope(scope),
    },
      el('span', { class: 'long', text: label }), el('span', { class: 'short', text: short }),
      el('span', { class: 'pill-count', text: String(count) })));
  }

  const activeFilters = activeFilterCount(state);
  const open = !!state.filtersOpen;
  const toggle = el('button', {
    class: 'filters-toggle', type: 'button', 'aria-expanded': String(open),
    'aria-controls': 'filter-panel', dataset: { fk: 'filters-toggle' },
    onclick: () => actions.setFiltersOpen(!open),
  },
    el('span', { class: 'long', text: 'Class, race, level' }), el('span', { class: 'short', text: 'Filters' }),
    activeFilters ? el('span', { class: 'pill-count is-on', text: String(activeFilters) }) : null,
    el('span', { class: 'chev', 'aria-hidden': 'true' }),
  );
  const frag = document.createDocumentFragment();
  frag.appendChild(el('div', { class: 'filters-bar' }, scopeRow, toggle));

  const panel = el('div', { id: 'filter-panel', class: 'filter-panel', hidden: !open });
  frag.appendChild(panel);
  if (!open) {
    container.appendChild(frag);
    return;
  }

  const cfg = state.manifest?.config || {};
  const levels = [...new Set([cfg.raidMinLevel, cfg.levelCap].filter(n => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
  if (levels.length) {
    panel.appendChild(group('Level',
      pill('Any', !state.minLevel, () => actions.setMinLevel(0), { fk: 'lvl:any' }),
      ...levels.map(lvl => pill(
        lvl === cfg.levelCap ? `${lvl} (cap)` : `${lvl}+`,
        state.minLevel === lvl,
        () => actions.setMinLevel(state.minLevel === lvl ? 0 : lvl),
        { fk: `lvl:${lvl}` },
      )),
    ));
  }

  if (index.classes.length) {
    panel.appendChild(group('Class', ...index.classes.map(cls => pill(
      cls, state.classes.has(cls), () => actions.toggleClass(cls),
      { swatch: classColor(cls), fk: `class:${cls}` },
    ))));
  }

  if (index.races.length > 1) {
    panel.appendChild(group('Race', ...index.races.map(race => pill(
      race, state.races.has(race), () => actions.toggleRace(race),
      { fk: `race:${race}` },
    ))));
  }

  if (index.owners.length > 1) {
    panel.appendChild(group('Player', ...index.owners.map(([id, label]) => pill(
      label, state.owners.has(id), () => actions.toggleOwner(id), { fk: `owner:${id}` },
    ))));
  }

  if (activeFilters) {
    panel.appendChild(el('button', {
      class: 'linklike filter-clear', type: 'button', text: 'Clear these filters',
      dataset: { fk: 'filters-clear' }, onclick: actions.clearFilters,
    }));
  }
  container.appendChild(frag);
}

function componentNote(member) {
  const c = member.components || {};
  if (c.details === 'carried_forward') return 'older data';
  return null;
}

function metaLine(member, now) {
  const parts = [];
  if (member.race) parts.push(member.race);
  const seen = seenText(member.lastLogin, now);
  if (seen) parts.push(seen);
  const note = componentNote(member);
  if (note) parts.push(note);
  return parts.join(' · ');
}

function getCardTemplate() {
  if (cardTemplate) return cardTemplate;
  const btn = document.createElement('button');
  btn.className = 'char-card';
  btn.type = 'button';

  const arch = document.createElement('span');
  arch.className = 'arch';
  arch.setAttribute('aria-hidden', 'true');
  const img = document.createElement('img');
  img.alt = '';
  img.width = 48;
  img.height = 48;
  img.loading = 'lazy';
  img.decoding = 'async';
  arch.appendChild(img);

  const id = document.createElement('span');
  id.className = 'char-id';
  const name = document.createElement('span');
  name.className = 'char-name';
  const spec = document.createElement('span');
  spec.className = 'char-spec';
  const dot = document.createElement('span');
  dot.className = 'class-dot';
  dot.setAttribute('aria-hidden', 'true');
  const specText = document.createElement('span');
  spec.appendChild(dot);
  spec.appendChild(specText);
  const meta = document.createElement('span');
  meta.className = 'char-meta';
  id.appendChild(name);
  id.appendChild(spec);
  id.appendChild(meta);

  const figs = document.createElement('span');
  figs.className = 'char-figures';
  const lvl = document.createElement('span');
  lvl.className = 'fig-level';
  const lvlVh = document.createElement('span');
  lvlVh.className = 'visually-hidden';
  lvlVh.textContent = 'Level ';
  const lvlB = document.createElement('b');
  lvl.appendChild(lvlVh);
  lvl.appendChild(lvlB);

  const ilvl = document.createElement('span');
  ilvl.className = 'fig-ilvl';
  const ilvlVh = document.createElement('span');
  ilvlVh.className = 'visually-hidden';
  ilvlVh.textContent = ', item level ';
  const ilvlB = document.createElement('b');
  ilvl.appendChild(ilvlVh);
  ilvl.appendChild(ilvlB);

  figs.appendChild(lvl);
  figs.appendChild(ilvl);
  btn.appendChild(arch);
  btn.appendChild(id);
  btn.appendChild(figs);
  cardTemplate = btn;
  return btn;
}

function createCard(member, index, manifest) {
  const key = identityKey(member);
  const known = hasProfile(member);
  const capped = isAtCap(member, manifest);
  const what = describe(member);
  const color = classColor(member.className);
  const initial = (member.name || '?')[0];

  const card = getCardTemplate().cloneNode(true);
  if (!known) card.className = 'char-card is-bare';
  card.setAttribute('data-key', key);
  card.setAttribute('data-fk', `row:${key}`);
  card._key = key;
  card._initial = initial;
  card._cmpActive = false;
  card._cmpSelected = false;

  const arch = card.firstChild;
  arch.style.setProperty('--class-color', color);
  const avatarHref = member.avatarUrl ? safeUrl(member.avatarUrl) : null;
  if (avatarHref) {
    arch.firstChild.setAttribute('src', avatarHref);
  } else {
    arch.className = 'arch is-empty';
    arch.textContent = initial;
  }

  const id = arch.nextSibling;
  id.firstChild.textContent = member.name;
  const spec = id.childNodes[1];
  if (what) {
    spec.firstChild.style.setProperty('--class-color', color);
    spec.lastChild.textContent = what;
  } else {
    spec.removeChild(spec.firstChild);
    spec.firstChild.textContent = 'No armory profile';
  }
  id.lastChild.textContent = metaLine(member, index ? index.now : Date.now());

  const figs = id.nextSibling;
  figs.firstChild.lastChild.textContent = member.level ? String(member.level) : '—';
  const ilvlWrap = figs.lastChild;
  if (capped) ilvlWrap.className = 'fig-ilvl is-cap';
  ilvlWrap.lastChild.textContent = ilvlText(member.ilvl);

  return card;
}

function applyCompareState(card, active, selected) {
  if (card._cmpActive === active && card._cmpSelected === selected) return;
  card._cmpActive = active;
  card._cmpSelected = selected;
  card.classList.toggle('is-selected', selected);
  if (active) {
    card.setAttribute('aria-pressed', String(selected));
    card.setAttribute('title', selected ? 'Selected for comparison' : 'Select for comparison');
    const last = card.lastChild;
    if (!last || !last.classList || !last.classList.contains('pick-mark')) {
      const mark = document.createElement('span');
      mark.className = 'pick-mark';
      mark.setAttribute('aria-hidden', 'true');
      card.appendChild(mark);
    }
  } else {
    card.removeAttribute('aria-pressed');
    card.removeAttribute('title');
    const last = card.lastChild;
    if (last && last.classList && last.classList.contains('pick-mark')) {
      card.removeChild(last);
    }
  }
}

function columnHead() {
  return el('div', { class: 'roster-colhead', 'aria-hidden': 'true' },
    el('span', { text: 'Level' }),
    el('span', {}, el('span', { class: 'long', text: 'Item level' }), el('span', { class: 'short', text: 'ilvl' })));
}

function classMakeup(members) {
  const counts = new Map();
  for (const m of members) if (m.className) counts.set(m.className, (counts.get(m.className) || 0) + 1);
  if (!counts.size) return null;
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || collator.compare(a[0], b[0]));
  const total = sorted.reduce((s, [, n]) => s + n, 0);
  const bar = el('div', { class: 'makeup-bar', 'aria-hidden': 'true' });
  const list = el('ul', { class: 'makeup-list' });
  for (const [cls, n] of sorted) {
    bar.appendChild(el('span', { style: { '--class-color': classColor(cls), 'flex-grow': String(n) } }));
    list.appendChild(el('li', {},
      el('span', { class: 'class-dot', 'aria-hidden': 'true', style: { '--class-color': classColor(cls) } }),
      el('span', { text: cls }),
      el('b', { text: String(n) }),
    ));
  }
  const unknown = members.length - total;
  return el('section', { class: 'aside-block' },
    el('h3', { class: 'eyebrow', text: 'Who we brought' }),
    bar, list,
    unknown ? el('p', { class: 'note', text: `${plural(unknown, 'member has', 'members have')} no armory profile, so their class is unknown.` }) : null,
  );
}

function buildAside(state) {
  const members = state.roster?.members || [];
  const cap = levelCap(state.manifest);
  const box = el('aside', { class: 'roster-aside', 'aria-label': 'About this guild' });
  const makeup = classMakeup(members);
  if (makeup) box.appendChild(makeup);
  box.appendChild(el('section', { class: 'aside-block' },
    el('h3', { class: 'eyebrow', text: 'Reading the numbers' }),
    el('p', { class: 'note', text: cap !== null
      ? `Item level only means something between characters at level ${cap}. Lower-level gear sits on older scales, so it is shown in grey and never ranked.`
      : 'Item level is shown as the armory reports it.' }),
    el('p', { class: 'note', text: 'A dash is a value the armory did not report. It is never zero.' }),
  ));
  return box;
}

function buildEmptyBox(state, empty) {
  const box = el('div', { class: 'empty-state' });
  if (empty?.hasFilters) {
    box.append(
      el('p', { class: 'empty-title', text: 'No characters match these filters.' }),
      el('p', { class: 'empty-hint', text: 'Try removing a filter or clearing the search.' }),
      el('button', { class: 'btn', type: 'button', text: 'Clear filters', dataset: { fk: 'empty-clear' }, onclick: empty.onClearFilters }),
    );
  } else if (empty?.scope && empty.scope !== 'all' && empty.total > 0) {
    const days = archiveDays(state.manifest);
    box.append(
      el('p', { class: 'empty-title', text: empty.scope === 'active' ? 'Nobody has been on lately.' : 'Everybody has been on lately.' }),
      el('p', { class: 'empty-hint', text: empty.scope === 'active'
        ? `No character has logged in within ${days} days of this snapshot.`
        : `Every character has logged in within ${days} days of this snapshot.` }),
      el('button', {
        class: 'btn', type: 'button', dataset: { fk: 'empty-all' },
        text: `Show all ${empty.total} characters`, onclick: empty.onShowAll,
      }),
    );
  } else {
    box.append(el('p', { class: 'empty-title', text: 'This guild has no members in the snapshot.' }));
  }
  return box;
}

function createMountedRoster(state, onOpen) {
  const layout = el('div', { class: 'roster-layout' });
  const main = el('div', { class: 'roster-main' });
  const grid = el('div', { class: 'roster-grid' });
  const h1 = columnHead();
  const h2 = columnHead();
  const aside = buildAside(state);
  layout.appendChild(main);

  const mounted = {
    roster: state.roster,
    manifest: state.manifest,
    layout,
    main,
    grid,
    h1,
    h2,
    aside,
    onOpen,
    cardByKey: new Map(),
    memberByKey: new Map(),
    lastKeys: null,
    lastCmpActive: false,
    lastSelectedKeys: [],
  };

  grid.addEventListener('click', e => {
    const card = e.target instanceof Element ? e.target.closest('.char-card') : null;
    if (!card) return;
    const m = mounted.memberByKey.get(card.dataset.key);
    if (m) mounted.onOpen(m);
  });

  grid.addEventListener('error', e => {
    const target = e.target;
    if (!(target instanceof HTMLImageElement)) return;
    const arch = target.parentElement;
    const card = arch?.parentElement;
    if (!arch || !arch.classList.contains('arch') || !card) return;
    arch.textContent = card._initial || '?';
    arch.classList.add('is-empty');
  }, true);

  return mounted;
}

export function isRosterMounted(container, state) {
  const mounted = mountedRosters.get(container);
  return Boolean(
    mounted
    && mounted.layout.parentNode === container
    && mounted.roster === state.roster
    && mounted.manifest === state.manifest
    && mounted.grid.parentNode === mounted.main,
  );
}

export function syncRosterCompare(container, state) {
  const mounted = mountedRosters.get(container);
  if (!mounted || mounted.grid.parentNode !== mounted.main) return false;
  const active = Boolean(state.compareMode);
  const selectedKeys = active ? state.compareKeys : [];
  if (active && mounted.lastCmpActive) {
    const prev = mounted.lastSelectedKeys;
    const nextSet = new Set(selectedKeys);
    for (let i = 0; i < prev.length; i += 1) {
      if (!nextSet.has(prev[i])) {
        const card = mounted.cardByKey.get(prev[i]);
        if (card) applyCompareState(card, true, false);
      }
    }
    for (let i = 0; i < selectedKeys.length; i += 1) {
      const card = mounted.cardByKey.get(selectedKeys[i]);
      if (card) applyCompareState(card, true, true);
    }
    mounted.lastSelectedKeys = selectedKeys.slice();
    return true;
  }
  const selected = new Set(selectedKeys);
  const children = mounted.grid.children;
  for (let i = 2; i < children.length; i += 1) {
    const card = children[i];
    applyCompareState(card, active, active && selected.has(card._key));
  }
  mounted.lastCmpActive = active;
  mounted.lastSelectedKeys = selectedKeys.slice();
  return true;
}

function sameKeys(prev, next) {
  if (!prev || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) if (prev[i] !== next[i]) return false;
  return true;
}

export function renderRoster(container, filtered, state, onOpen, compare = null, empty = null) {
  let mounted = mountedRosters.get(container);
  const sameData = mounted
    && mounted.roster === state.roster
    && mounted.manifest === state.manifest;

  if (!sameData) {
    mounted = createMountedRoster(state, onOpen);
    mountedRosters.set(container, mounted);
  } else {
    mounted.onOpen = onOpen;
  }

  if (mounted.layout.parentNode !== container) {
    clear(container);
    container.appendChild(mounted.layout);
  }

  if (!filtered.length) {
    if (mounted.aside.parentNode === mounted.layout) mounted.layout.removeChild(mounted.aside);
    mounted.main.replaceChildren(buildEmptyBox(state, empty));
    mounted.lastKeys = null;
    return;
  }

  const index = getRosterIndex(state.roster, state.manifest);
  const active = Boolean(compare?.active);
  const selected = compare?.selected || null;
  const nextKeys = new Array(filtered.length);
  for (let i = 0; i < filtered.length; i += 1) {
    nextKeys[i] = identityKey(filtered[i]);
  }

  if (mounted.aside.parentNode !== mounted.layout) {
    mounted.layout.appendChild(mounted.aside);
  }

  if (mounted.grid.parentNode === mounted.main && sameKeys(mounted.lastKeys, nextKeys)) {
    for (let i = 0; i < nextKeys.length; i += 1) {
      const k = nextKeys[i];
      const card = mounted.cardByKey.get(k);
      if (card) applyCompareState(card, active, active && selected.has(k));
    }
    mounted.lastCmpActive = active;
    mounted.lastSelectedKeys = active ? [...selected] : [];
    return;
  }

  const frag = document.createDocumentFragment();
  for (let i = 0; i < filtered.length; i += 1) {
    const m = filtered[i];
    const k = nextKeys[i];
    let card = mounted.cardByKey.get(k);
    if (!card) {
      card = createCard(m, index, state.manifest);
      mounted.cardByKey.set(k, card);
      mounted.memberByKey.set(k, m);
    }
    applyCompareState(card, active, active && selected.has(k));
    frag.appendChild(card);
  }

  mounted.grid.replaceChildren(mounted.h1, mounted.h2, frag);
  if (mounted.grid.parentNode !== mounted.main) {
    mounted.main.replaceChildren(mounted.grid);
  }
  mounted.lastKeys = nextKeys;
  mounted.lastCmpActive = active;
  mounted.lastSelectedKeys = active ? [...selected] : [];
}
