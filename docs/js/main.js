import { el, clear, icon } from './dom.js';
import { fetchManifest, fetchSnapshotFile, getCachedSnapshotFile, checkForUpdates, identityKey } from './api.js';
import { getState, setState, subscribe } from './state.js';
import { readUrl, syncUrl, normalizeUrl, onPopstate } from './router.js';
import { renderFreshness, renderStaleBanner } from './views/banner.js';
import {
  renderFilters, renderLead, renderRoster, filterMembers, activeFilterCount,
  getMemberByKey, isRosterMounted, syncRosterCompare,
} from './views/roster.js';
import { renderStage, fitPoster } from './views/stage.js';
import { TABS, AUTO_REFRESH } from './config.js';

const $ = id => document.getElementById(id);
const ui = {
  root: document.documentElement,
  title: $('guild-title'),
  subtitle: $('guild-subtitle'),
  gameSwitch: $('game-switch'),
  switcher: $('guild-switcher'),
  freshness: $('freshness'),
  banner: $('stale-banner'),
  refresh: $('refresh'),
  updateNotice: $('update-notice'),
  stage: $('stage'),
  lineup: $('lineup'),
  captions: $('stage-captions'),
  tabsBar: document.querySelector('.tabs-bar'),
  tabs: $('tabs'),
  viewHead: $('view-head'),
  toolbar: $('toolbar'),
  search: $('search'),
  sort: $('sort'),
  compareToggle: $('compare-toggle'),
  compareBar: $('compare-bar'),
  filters: $('filters'),
  stats: $('stats'),
  resultCount: $('result-count'),
  view: $('view'),
  bottomNav: $('bottom-nav'),
  dialog: $('detail-dialog'),
  compareDialog: $('compare-dialog'),
};

const NAV_ICONS = {
  roster: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M4 20c0-3.3 3.6-5 8-5s8 1.7 8 5'],
  leaderboard: ['M5 20V10M12 20V4M19 20v-7'],
  raids: ['M4 4l16 16M20 4L4 20', 'M4 4v4M4 4h4M20 4v4M20 4h-4'],
  collections: ['M4 7h16v13H4Z', 'M8 7V4h8v3'],
};

const VIEW_TITLES = {
  roster: 'The roster',
  leaderboard: 'Leaderboard',
  raids: 'Raids',
  collections: 'Collections',
};

const VIEW_LOADERS = {
  leaderboard: () => import('./views/leaderboard.js'),
  raids: () => import('./views/raids.js'),
  collections: () => import('./views/collections.js'),
  forever: () => import('./views/forever.js'),
  detail: () => import('./views/detail.js'),
  compare: () => import('./views/compare.js'),
};

const viewModules = {};
const viewPromises = {};
let detailSetupDone = false;
let compareSetupDone = false;

function loadViewModule(name) {
  if (viewModules[name]) return Promise.resolve(viewModules[name]);
  if (!viewPromises[name]) {
    viewPromises[name] = VIEW_LOADERS[name]().then(mod => {
      viewModules[name] = mod;
      return mod;
    }).catch(err => {
      delete viewPromises[name];
      throw err;
    });
  }
  return viewPromises[name];
}

function requestViewModule(name, onReady) {
  if (viewModules[name]) return viewModules[name];
  const requested = getState();
  loadViewModule(name).then(onReady, () => {
    const cur = getState();
    if (name === 'detail' || name === 'compare') {
      if (cur.game !== 'retail' || cur.tab !== requested.tab) return;
      if (name === 'detail') {
        if (!cur.detailKey || cur.detailKey !== requested.detailKey) return;
        setState({ detailKey: null });
      } else {
        if (cur.compareKeys.length !== 2 || cur.compareKeys.join(',') !== requested.compareKeys.join(',')) return;
        setState({ compareKeys: [] });
      }
      showNotice('Could not load this dialog. Please try again.');
      return;
    }
    if (name !== (cur.game === 'forever' ? 'forever' : cur.tab)) return;
    clear(ui.view);
    ui.view.appendChild(emptyBox(
      el('p', { class: 'empty-title', text: 'This view could not be loaded.' }),
      el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: () => location.reload() }),
    ));
  });
  return null;
}

function guildList(manifest) {
  const fromConfig = manifest?.config?.guilds;
  if (Array.isArray(fromConfig) && fromConfig.length) return fromConfig.map(g => g.slug);
  return Object.keys(manifest?.guilds || {});
}

function titleFromSlug(slug) {
  return String(slug || '').split('-').filter(Boolean)
    .map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
}

function factionOf(state, slug = state.guild) {
  const cfgGuild = (state.manifest?.config?.guilds || []).find(g => g.slug === slug);
  const raw = (slug === state.guild && state.roster?.faction) || cfgGuild?.faction || '';
  const f = String(raw).toLowerCase();
  return f === 'horde' || f === 'alliance' ? f : null;
}

const inflight = new Map();
function once(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

function loadRoster(slug) {
  const { manifest } = getState();
  const rel = `guilds/${slug}.json`;
  const cached = getCachedSnapshotFile(manifest, rel);
  if (cached !== undefined) {
    setState({ roster: cached, loadError: null });
    return Promise.resolve();
  }
  setState({ roster: null, loadError: null });
  const current = () => getState().guild === slug && getState().manifest === manifest;
  return once(`roster:${slug}:${manifest?.snapshotId}`, async () => {
    try {
      const roster = await fetchSnapshotFile(manifest, rel);
      if (!current()) return;
      setState({ roster });
    } catch (err) {
      if (!current()) return;
      setState({ roster: null, loadError: String(err?.message || err) });
    }
  });
}

function loadRaids(slug) {
  const state = getState();
  if (state.raids && state.raids.slug === slug) return Promise.resolve();
  const { manifest } = state;
  const raidsRel = `raids/${slug}.json`;
  const cachedRaids = getCachedSnapshotFile(manifest, raidsRel);
  const cachedCatalog = state.catalog !== undefined
    ? state.catalog
    : getCachedSnapshotFile(manifest, 'raid-catalog.json');
  if (cachedRaids !== undefined && cachedCatalog !== undefined) {
    const tiers = cachedCatalog?.tiers || [];
    const tierId = tiers.some(t => t.id === state.tierId) ? state.tierId : (tiers[0]?.id ?? null);
    setState({ raids: cachedRaids ? { ...cachedRaids, slug } : null, catalog: cachedCatalog ?? null, tierId });
    return Promise.resolve();
  }
  return once(`raids:${slug}:${manifest.snapshotId}`, async () => {
    const [raids, catalog] = await Promise.all([
      fetchSnapshotFile(manifest, raidsRel).catch(() => null),
      state.catalog !== undefined
        ? Promise.resolve(state.catalog)
        : fetchSnapshotFile(manifest, 'raid-catalog.json').catch(() => null),
    ]);
    if (getState().guild !== slug || getState().manifest !== manifest) return;
    const tiers = catalog?.tiers || [];
    const tierId = tiers.some(t => t.id === getState().tierId) ? getState().tierId : (tiers[0]?.id ?? null);
    setState({ raids: raids ? { ...raids, slug } : null, catalog: catalog ?? null, tierId });
  });
}

function loadCollectionsIndex(slug) {
  const state = getState();
  if (state.collectionsIndex && state.collectionsIndex.slug === slug) return Promise.resolve();
  const { manifest } = state;
  const rel = `collections/${slug}/index.json`;
  const cached = getCachedSnapshotFile(manifest, rel);
  if (cached !== undefined) {
    const keys = Object.keys(cached.characters || {});
    const collectionKey = keys.includes(state.collectionKey) ? state.collectionKey : (keys[0] || null);
    setState({ collectionsIndex: { ...cached, slug }, collectionKey });
    return Promise.resolve();
  }
  return once(`collections:${slug}:${manifest.snapshotId}`, async () => {
    const index = await fetchSnapshotFile(manifest, rel)
      .catch(() => ({ characters: {} }));
    if (getState().guild !== slug || getState().manifest !== manifest) return;
    const keys = Object.keys(index.characters || {});
    const collectionKey = keys.includes(getState().collectionKey) ? getState().collectionKey : (keys[0] || null);
    setState({ collectionsIndex: { ...index, slug }, collectionKey });
  });
}

function ensureTabData(state) {
  if (state.game !== 'retail' || !state.guild || !state.manifest) return;
  if (state.tab === 'raids') loadRaids(state.guild);
  if (state.tab === 'collections') {
    if (!state.collectionsIndex || state.collectionsIndex.slug !== state.guild) {
      loadCollectionsIndex(state.guild);
    } else {
      const mod = requestViewModule('collections', () => {
        const cur = getState();
        if (cur.game === 'retail' && cur.tab === 'collections') {
          ensureTabData(cur);
          renderViewWithFocus(cur, ['collectionsIndex']);
        }
      });
      if (mod) mod.ensureCollection(state, setState);
    }
  }
}

function focusToken() {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return null;
  return { fk: active.dataset.fk || null, inView: ui.view.contains(active) || ui.filters.contains(active) };
}

function restoreFocus(token) {
  if (!token) return;
  const active = document.activeElement;
  if (active && active !== document.body && document.contains(active)) return;
  if (ui.dialog.open || ui.compareDialog.open) return;
  const target = token.fk ? document.querySelector(`[data-fk="${CSS.escape(token.fk)}"]`) : null;
  if (target instanceof HTMLElement && !target.closest('[hidden]')) target.focus({ preventScroll: true });
  else if (token.inView) ui.view.focus({ preventScroll: true });
}

function renderGameSwitch(state) {
  ui.root.dataset.game = state.game;
  for (const btn of ui.gameSwitch.querySelectorAll('button')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.game === state.game));
  }
}

function renderSwitcher(state) {
  clear(ui.switcher);
  const slugs = guildList(state.manifest);
  ui.switcher.hidden = slugs.length < 2 || state.game !== 'retail';
  for (const slug of slugs) {
    const faction = factionOf(state, slug);
    ui.switcher.appendChild(el('button', {
      type: 'button', class: faction ? `guild-btn is-${faction}` : 'guild-btn',
      'aria-pressed': String(slug === state.guild),
      dataset: { fk: `guild:${slug}` },
      onclick: () => switchGuild(slug),
    }, el('span', { class: 'faction-dot', 'aria-hidden': 'true' }), el('span', { text: titleFromSlug(slug) })));
  }
}

function setPoster(text) {
  if (ui.title.dataset.text === text) return;
  ui.title.dataset.text = text;
  clear(ui.title);
  text.split(/\s+/).filter(Boolean).forEach((word, i) => {
    if (i) ui.title.append(' ');
    ui.title.appendChild(el('span', { text: word }));
  });
}

function renderHeaderText(state) {
  if (state.game === 'forever') {
    delete ui.root.dataset.faction;
    setPoster('Forever');
    ui.subtitle.textContent = 'World of Warcraft: Forever';
    document.title = 'Forever — coming soon';
    return;
  }
  const name = state.roster?.guild || titleFromSlug(state.guild || '');
  if (name) setPoster(name);
  const faction = factionOf(state);
  if (faction) ui.root.dataset.faction = faction; else delete ui.root.dataset.faction;
  const cfgGuild = (state.manifest?.config?.guilds || []).find(g => g.slug === state.guild);
  const realm = state.roster?.realm || (cfgGuild?.realm ? titleFromSlug(cfgGuild.realm) : null);
  const region = (state.manifest?.config?.region || state.manifest?.region || '').toUpperCase();
  const where = [realm, region].filter(Boolean).join('-');
  const count = state.roster?.members?.length;
  ui.subtitle.textContent = [
    faction ? faction[0].toUpperCase() + faction.slice(1) : null,
    where || null,
    count ? `${count} ${count === 1 ? 'member' : 'members'}` : null,
  ].filter(Boolean).join(' · ') || 'Loading…';
  document.title = `${name || 'Guild'} — guild roster`;
}

let lastThemeKey = null;
const themeColorMeta = document.querySelector('meta[name="theme-color"]');

function syncThemeColor() {
  const key = `${ui.root.dataset.game || ''}:${ui.root.dataset.faction || ''}`;
  if (key === lastThemeKey) return;
  lastThemeKey = key;
  const color = getComputedStyle(ui.root).getPropertyValue('--stage-0').trim();
  if (themeColorMeta && color) themeColorMeta.setAttribute('content', color);
}

function renderTabs(state) {
  clear(ui.tabs);
  clear(ui.bottomNav);
  const retail = state.game === 'retail';
  ui.tabsBar.hidden = !retail;
  ui.bottomNav.hidden = !retail;
  if (!retail) return;
  TABS.forEach((tab, i) => {
    const selected = state.tab === tab.id;
    ui.tabs.appendChild(el('button', {
      type: 'button', role: 'tab', id: `tab-${tab.id}`,
      'aria-selected': String(selected),
      'aria-controls': 'view',
      tabindex: selected ? '0' : '-1',
      dataset: { fk: `tab:${tab.id}` },
      text: tab.label,
      onclick: () => setState({ tab: tab.id }),
      onkeydown: e => tabKeydown(e, i),
    }));
    const btn = el('button', {
      type: 'button', 'aria-current': selected ? 'true' : null,
      dataset: { fk: `nav:${tab.id}` },
      onclick: () => setState({ tab: tab.id }),
    }, icon(NAV_ICONS[tab.id] || [], { size: 20 }), el('span', { text: tab.label }));
    ui.bottomNav.appendChild(btn);
  });
}

function tabKeydown(e, index) {
  const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!dir) return;
  e.preventDefault();
  const next = TABS[(index + dir + TABS.length) % TABS.length];
  setState({ tab: next.id });
  document.getElementById(`tab-${next.id}`)?.focus();
}

const openSheet = member => setState({ detailKey: identityKey(member) });

const openMember = member => {
  const state = getState();
  if (state.tab === 'roster' && state.compareMode) {
    const key = identityKey(member);
    const keys = state.compareKeys.includes(key)
      ? state.compareKeys.filter(k => k !== key)
      : [...state.compareKeys, key].slice(-2);
    setState({ compareKeys: keys });
    return;
  }
  openSheet(member);
};

const actions = {
  setScope: scope => setState({ scope }),
  setFiltersOpen: filtersOpen => setState({ filtersOpen }),
  toggleOwner: owner => setState({ owners: toggled(getState().owners, owner) }),
  toggleClass: cls => setState({ classes: toggled(getState().classes, cls) }),
  toggleRace: race => setState({ races: toggled(getState().races, race) }),
  setMinLevel: minLevel => setState({ minLevel }),
  setCategory: category => setState({ category }),
  setTier: tierId => setState({ tierId }),
  setDifficulty: difficulty => setState({ difficulty }),
  setCollectionKey: collectionKey => setState({ collectionKey }),
  setCollectionKind: collectionKind => setState({ collectionKind, rarity: null }),
  setRarity: rarity => setState({ rarity }),
  toggleFavorites: () => setState({ favoritesOnly: !getState().favoritesOnly }),
  clearFilters: () => {
    ui.search.value = '';
    setState({ search: '', owners: new Set(), classes: new Set(), races: new Set(), minLevel: 0 });
  },
};

function hasRosterFilters(state) {
  return !!(state.search.trim() || activeFilterCount(state));
}

function toggled(set, value) {
  const next = new Set(set);
  if (next.has(value)) next.delete(value); else next.add(value);
  return next;
}

function renderCompareBar(state) {
  const active = state.game === 'retail' && state.tab === 'roster' && state.compareMode;
  ui.compareToggle.setAttribute('aria-pressed', String(!!state.compareMode));
  ui.compareBar.hidden = !active;
  clear(ui.compareBar);
  if (!active) return;
  const picked = state.compareKeys
    .map(k => getMemberByKey(state.roster, k)?.name)
    .filter(Boolean);
  const text = picked.length === 0 ? 'Compare: pick two characters.'
    : picked.length === 1 ? `Compare: ${picked[0]} selected — pick one more.`
    : `Comparing ${picked[0]} and ${picked[1]}.`;
  ui.compareBar.append(
    el('span', { text }),
    el('button', {
      class: 'btn btn-quiet', type: 'button', text: 'Exit compare',
      onclick: () => setState({ compareMode: false, compareKeys: [] }),
    }),
  );
}

let lastViewHeadTitle = undefined;
function setViewHead(title) {
  if (title === lastViewHeadTitle) return;
  lastViewHeadTitle = title;
  clear(ui.viewHead);
  ui.viewHead.hidden = !title;
  if (title) ui.viewHead.appendChild(el('h2', { class: 'view-title', text: title }));
}

function emptyBox(...children) {
  return el('div', { class: 'empty-state' }, ...children);
}

function renderUnavailable() {
  clear(ui.filters);
  clear(ui.view);
  ui.view.appendChild(emptyBox(
    el('p', { class: 'empty-title', text: 'Dashboard data is unavailable right now.' }),
    el('p', { class: 'empty-hint', text: 'Try again in a moment, or check back after the next hourly refresh.' }),
    el('div', { class: 'empty-actions' },
      el('button', { class: 'btn', type: 'button', text: 'Retry', onclick: () => location.reload() }),
    ),
  ));
}

function renderViewWithFocus(state, changed) {
  const focus = focusToken();
  renderView(state, changed);
  restoreFocus(focus);
}

const ROSTER_LEAD_KEYS = new Set(['manifest', 'game', 'guild', 'roster', 'tab', 'loadError', 'bootError']);
const ROSTER_FILTER_KEYS = new Set([
  'manifest', 'game', 'guild', 'roster', 'tab', 'loadError', 'bootError',
  'scope', 'owners', 'classes', 'races', 'minLevel', 'filtersOpen',
]);
const ROSTER_LIST_KEYS = new Set([
  'manifest', 'game', 'guild', 'roster', 'tab', 'loadError', 'bootError',
  'search', 'sort', 'scope', 'owners', 'classes', 'races', 'minLevel',
]);
const COMPARE_ONLY_KEYS = new Set(['compareMode', 'compareKeys']);

function anyIn(changed, keySet) {
  if (!changed) return true;
  for (let i = 0; i < changed.length; i += 1) if (keySet.has(changed[i])) return true;
  return false;
}

function allIn(changed, keySet) {
  if (!changed || !changed.length) return false;
  for (let i = 0; i < changed.length; i += 1) if (!keySet.has(changed[i])) return false;
  return true;
}

function renderView(state, changed = null) {
  const retail = state.game === 'retail';
  const isRoster = retail && state.tab === 'roster';
  const prevTab = ui.view.dataset.tab;
  const nextTab = retail ? state.tab : 'forever';
  const tabChanged = prevTab !== nextTab;

  ui.toolbar.hidden = !isRoster;
  ui.stats.hidden = !isRoster;
  ui.resultCount.hidden = !isRoster;
  if (!isRoster) {
    if (ui.stats.childNodes.length) clear(ui.stats);
    if (ui.resultCount.textContent) ui.resultCount.textContent = '';
  }
  if (tabChanged || anyIn(changed, COMPARE_ONLY_KEYS) || anyIn(changed, ROSTER_LEAD_KEYS)) {
    renderCompareBar(state);
  }
  ui.view.dataset.tab = nextTab;
  ui.filters.dataset.tab = nextTab;

  if (!retail) {
    setViewHead(null);
    clear(ui.filters);
    const mod = requestViewModule('forever', () => {
      const cur = getState();
      if (cur.game === 'forever') renderViewWithFocus(cur, ['game']);
    });
    if (!mod) {
      clear(ui.view);
      ui.view.appendChild(emptyBox(el('p', { class: 'empty-title', text: 'Loading Forever…' })));
    }
    if (mod) {
      const names = guildList(state.manifest).map(titleFromSlug);
      mod.renderForever(ui.view, { guildNames: names, onRetail: () => switchGame('retail') });
    }
    return;
  }

  setViewHead(VIEW_TITLES[state.tab] || VIEW_TITLES.roster);

  if (state.bootError) { renderUnavailable(); return; }

  if (state.loadError) {
    clear(ui.filters);
    clear(ui.view);
    clear(ui.stats);
    ui.view.appendChild(emptyBox(
      el('p', { class: 'empty-title', text: 'The roster could not be loaded.' }),
      el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: () => loadRoster(state.guild) }),
    ));
    return;
  }
  if (!state.roster) {
    clear(ui.filters);
    clear(ui.view);
    clear(ui.stats);
    ui.view.appendChild(emptyBox(el('p', { class: 'empty-title', text: 'Loading roster…' })));
    return;
  }

  switch (state.tab) {
    case 'leaderboard': {
      const mod = requestViewModule('leaderboard', () => {
        const cur = getState();
        if (cur.game === 'retail' && cur.tab === 'leaderboard') renderViewWithFocus(cur, ['tab']);
      });
      if (!mod) {
        clear(ui.filters);
        clear(ui.view);
        ui.view.appendChild(emptyBox(el('p', { class: 'empty-title', text: 'Loading leaderboard…' })));
        return;
      }
      mod.renderLeaderboardFilters(ui.filters, state, actions);
      mod.renderLeaderboard(ui.view, state, openSheet, actions);
      break;
    }
    case 'raids': {
      const mod = requestViewModule('raids', () => {
        const cur = getState();
        if (cur.game === 'retail' && cur.tab === 'raids') renderViewWithFocus(cur, ['tab']);
      });
      if (!mod) {
        clear(ui.filters);
        clear(ui.view);
        ui.view.appendChild(emptyBox(el('p', { class: 'empty-title', text: 'Loading raids…' })));
        return;
      }
      mod.renderRaidFilters(ui.filters, state, actions);
      mod.renderRaids(ui.view, state, openSheet);
      break;
    }
    case 'collections': {
      const mod = requestViewModule('collections', () => {
        const cur = getState();
        if (cur.game === 'retail' && cur.tab === 'collections') {
          ensureTabData(cur);
          renderViewWithFocus(cur, ['tab']);
        }
      });
      if (!mod) {
        clear(ui.filters);
        clear(ui.view);
        ui.view.appendChild(emptyBox(el('p', { class: 'empty-title', text: 'Loading collections…' })));
        return;
      }
      if (tabChanged || !ui.filters.childNodes.length || !changed || !allIn(changed, new Set(['collections']))) {
        mod.renderCollectionFilters(ui.filters, state, actions);
      }
      mod.renderCollections(ui.view, state);
      break;
    }
    default: {
      if (tabChanged || !ui.stats.childNodes.length || anyIn(changed, ROSTER_LEAD_KEYS)) {
        renderLead(ui.stats, state);
      }
      if (tabChanged || !ui.filters.childNodes.length || anyIn(changed, ROSTER_FILTER_KEYS)) {
        renderFilters(ui.filters, state, actions);
      }
      const mounted = isRosterMounted(ui.view, state);
      if (mounted && changed && allIn(changed, new Set(['filtersOpen']))) return;
      if (mounted && changed && allIn(changed, COMPARE_ONLY_KEYS)) {
        syncRosterCompare(ui.view, state);
        return;
      }
      if (!mounted || tabChanged || anyIn(changed, ROSTER_LIST_KEYS) || anyIn(changed, COMPARE_ONLY_KEYS)) {
        const filtered = filterMembers(state);
        const total = (state.roster.members || []).length;
        const narrowed = filtered.length !== total;
        ui.resultCount.textContent = narrowed ? `Showing ${filtered.length} of ${total} characters` : '';
        ui.resultCount.classList.toggle('is-empty', !narrowed);
        renderRoster(ui.view, filtered, state, openMember, {
          active: state.compareMode, selected: new Set(state.compareKeys),
        }, {
          hasFilters: hasRosterFilters(state),
          onClearFilters: actions.clearFilters,
          scope: state.scope,
          total,
          onShowAll: () => actions.setScope('all'),
        });
      }
    }
  }
}

const stageUi = {
  stage: ui.stage, title: ui.title, lineup: ui.lineup, captions: ui.captions,
  rerenderStage: () => renderStage(stageUi, getState(), openSheet),
};

function syncDialog(state) {
  if (!state.detailKey || state.game !== 'retail') {
    if (ui.dialog.open) ui.dialog.close();
    return;
  }
  const member = getMemberByKey(state.roster, state.detailKey);
  if (!member) return;
  const snap = state.manifest?.snapshotId || '';
  if (ui.dialog.dataset.key === state.detailKey && ui.dialog.open && ui.dialog.dataset.snap === snap) return;
  const openWith = mod => {
    if (!detailSetupDone) {
      detailSetupDone = true;
      mod.setupDialog(ui.dialog, () => {
        if (getState().detailKey) setState({ detailKey: null });
      });
    }
    const cur = getState();
    if (cur.game !== 'retail' || cur.detailKey !== state.detailKey) return;
    const curMember = getMemberByKey(cur.roster, cur.detailKey);
    if (!curMember) return;
    if (ui.dialog.open && ui.dialog.dataset.key === cur.detailKey && ui.dialog.dataset.snap === snap) return;
    mod.openDetail(ui.dialog, curMember, cur, { onOpen: openSheet });
  };
  const mod = requestViewModule('detail', openWith);
  if (mod) openWith(mod);
}

function syncCompareDialog(state) {
  const keys = state.game === 'retail' && state.tab === 'roster' && state.compareMode ? state.compareKeys : [];
  if (keys.length < 2) {
    if (ui.compareDialog.open) ui.compareDialog.close();
    return;
  }
  const members = keys.map(k => getMemberByKey(state.roster, k));
  if (members.some(m => !m)) return;
  const snap = state.manifest?.snapshotId || '';
  const keysJoined = keys.join(',');
  if (ui.compareDialog.open && ui.compareDialog.dataset.keys === keysJoined
    && ui.compareDialog.dataset.snap === snap) return;
  const openWith = mod => {
    if (!compareSetupDone) {
      compareSetupDone = true;
      mod.setupCompareDialog(ui.compareDialog, () => {
        if (getState().compareKeys.length === 2) setState({ compareKeys: [] });
      });
    }
    const cur = getState();
    const curKeys = cur.game === 'retail' && cur.tab === 'roster' && cur.compareMode ? cur.compareKeys : [];
    if (curKeys.length < 2 || curKeys.join(',') !== keysJoined) return;
    const curMembers = curKeys.map(k => getMemberByKey(cur.roster, k));
    if (curMembers.some(m => !m)) return;
    if (ui.compareDialog.open && ui.compareDialog.dataset.keys === keysJoined && ui.compareDialog.dataset.snap === snap) return;
    mod.openCompare(ui.compareDialog, curMembers, cur);
  };
  const mod = requestViewModule('compare', openWith);
  if (mod) openWith(mod);
}

let refreshing = null;
let lastCheckAt = 0;
let noticeTimer = null;

function showNotice(text) {
  ui.updateNotice.textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { ui.updateNotice.textContent = ''; }, 8000);
}

function setRefreshBusy(busy) {
  ui.refresh.disabled = busy;
  ui.refresh.setAttribute('aria-busy', String(busy));
  ui.refresh.classList.toggle('is-busy', busy);
}

async function applySnapshot(manifest) {
  const slug = getState().guild;
  const roster = slug ? await fetchSnapshotFile(manifest, `guilds/${slug}.json`) : null;
  if (getState().guild !== slug) return;
  setState({
    manifest,
    ...(slug ? { roster, loadError: null } : {}),
    catalog: undefined, raids: null,
    collectionsIndex: null, collections: {},
  });
}

function refresh({ manual = false } = {}) {
  if (refreshing) return refreshing;
  const current = getState().manifest;
  if (!current) {
    if (manual) location.reload();
    return Promise.resolve();
  }
  if (manual) {
    setRefreshBusy(true);
    ui.updateNotice.textContent = 'Checking…';
  }
  lastCheckAt = Date.now();
  refreshing = (async () => {
    try {
      const { updated, manifest } = await checkForUpdates(current);
      if (updated) {
        await applySnapshot(manifest);
        showNotice('Updated to the latest snapshot.');
      } else {
        if (getState().loadError) loadRoster(getState().guild);
        if (manual) showNotice('Up to date.');
      }
    } catch (_) {
      if (manual) showNotice('Could not reach the snapshot right now.');
    } finally {
      if (manual) setRefreshBusy(false);
      tickFreshness();
      refreshing = null;
    }
  })();
  return refreshing;
}

function renderBanners(state) {
  renderFreshness(ui.freshness, state.manifest);
  if (state.game === 'retail') renderStaleBanner(ui.banner, state.manifest, state.guild);
  else { clear(ui.banner); ui.banner.hidden = true; }
}

function tickFreshness() {
  const state = getState();
  if (!state.manifest) return;
  renderBanners(state);
}

function startAutoRefresh() {
  setInterval(tickFreshness, AUTO_REFRESH.tickMs);
  setInterval(() => {
    if (document.visibilityState === 'visible') refresh();
  }, AUTO_REFRESH.pollMs);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    tickFreshness();
    if (Date.now() - lastCheckAt >= AUTO_REFRESH.pollMs) refresh();
  });
  window.addEventListener('online', () => refresh());
}

function guildScopedReset() {
  return {
    detailKey: null, owners: new Set(), classes: new Set(), races: new Set(), minLevel: 0, search: '',
    compareKeys: [],
    raids: null, tierId: null,
    collectionsIndex: null, collectionKey: null, collections: {},
  };
}

function switchGuild(slug) {
  if (slug === getState().guild) return;
  const { manifest } = getState();
  const cached = getCachedSnapshotFile(manifest, `guilds/${slug}.json`);
  ui.search.value = '';
  if (cached !== undefined) {
    setState({ guild: slug, ...guildScopedReset(), roster: cached, loadError: null });
    return;
  }
  setState({ guild: slug, ...guildScopedReset() });
  loadRoster(slug);
}

function switchGame(game) {
  if (game === getState().game) return;
  setState({ game, detailKey: null });
  window.scrollTo({ top: 0 });
}

function buildUrlPatch(urlState, manifest) {
  const slugs = guildList(manifest);
  const guild = slugs.includes(urlState.guild) ? urlState.guild : slugs[0] || null;
  const guildChanged = guild !== getState().guild;
  const hasDrawerFilter = urlState.classes.size || urlState.races.size || urlState.owners.size || urlState.minLevel;
  return {
    guild,
    guildChanged,
    patch: {
      ...(guildChanged ? guildScopedReset() : {}),
      game: urlState.game,
      guild,
      tab: TABS.some(t => t.id === urlState.tab) ? urlState.tab : 'roster',
      detailKey: urlState.detailKey,
      search: urlState.search,
      sort: urlState.sort,
      scope: urlState.scope,
      owners: urlState.owners,
      classes: urlState.classes,
      races: urlState.races,
      minLevel: urlState.minLevel,
      ...(hasDrawerFilter ? { filtersOpen: true } : {}),
      compareMode: urlState.compareMode,
      compareKeys: urlState.compareKeys,
      category: urlState.category,
      tierId: urlState.tierId,
      difficulty: ['normal', 'heroic', 'mythic'].includes(urlState.difficulty) ? urlState.difficulty : 'normal',
      collectionKey: urlState.collectionKey,
      collectionKind: urlState.collectionKind === 'mounts' ? 'mounts' : 'pets',
      rarity: urlState.rarity,
      favoritesOnly: urlState.favoritesOnly,
    },
  };
}

function applyUrl(urlState, { load = false, extraPatch = null } = {}) {
  const manifest = extraPatch?.manifest ?? getState().manifest;
  const { guild, guildChanged, patch } = buildUrlPatch(urlState, manifest);
  const combined = extraPatch ? { ...extraPatch, ...patch } : patch;
  const cached = guild && (load || guildChanged) ? getCachedSnapshotFile(manifest, `guilds/${guild}.json`) : undefined;
  if (cached !== undefined) {
    combined.roster = cached;
    combined.loadError = null;
  }
  setState(combined);
  ui.search.value = urlState.search;
  ui.sort.value = getState().sort;
  if (guild && (load || guildChanged) && cached === undefined) loadRoster(guild);
}

const VIEW_KEYS = new Set([
  'manifest', 'game', 'guild', 'roster', 'tab', 'loadError', 'bootError',
  'search', 'sort', 'scope', 'owners', 'classes', 'races', 'minLevel', 'filtersOpen',
  'compareMode', 'compareKeys',
  'category',
  'catalog', 'raids', 'tierId', 'difficulty',
  'collectionsIndex', 'collectionKey', 'collectionKind', 'rarity', 'favoritesOnly', 'collections',
]);

async function boot() {
  ui.search.addEventListener('input', () => setState({ search: ui.search.value }));
  ui.sort.addEventListener('change', () => setState({ sort: ui.sort.value }));
  ui.compareToggle.addEventListener('click', () => {
    const on = !getState().compareMode;
    setState({ compareMode: on, compareKeys: [] });
  });
  ui.refresh.addEventListener('click', () => refresh({ manual: true }));
  for (const btn of ui.gameSwitch.querySelectorAll('button')) {
    btn.addEventListener('click', () => switchGame(btn.dataset.game));
  }
  ui.view.tabIndex = -1;
  onPopstate(urlState => applyUrl(urlState));

  let urlReady = false;

  subscribe((state, changed) => {
    const has = (...keys) => keys.some(k => changed.includes(k));
    const focus = focusToken();
    if (urlReady) syncUrl(state, changed);
    if (has('game')) renderGameSwitch(state);
    if (has('manifest', 'guild', 'game')) {
      renderSwitcher(state);
      renderBanners(state);
    }
    if (has('roster', 'guild', 'manifest', 'game')) { renderHeaderText(state); syncThemeColor(); }
    if (has('tab', 'game')) renderTabs(state);
    if (has('manifest', 'game', 'guild', 'roster', 'tab')) renderStage(stageUi, state, openSheet);
    if (anyIn(changed, VIEW_KEYS)) renderView(state, changed);
    restoreFocus(focus);
    ensureTabData(state);
    syncDialog(state);
    syncCompareDialog(state);
  });

  const initialUrl = readUrl();
  if (initialUrl.game === 'forever') loadViewModule('forever').catch(() => {});
  else if (initialUrl.tab && initialUrl.tab !== 'roster' && VIEW_LOADERS[initialUrl.tab]) {
    loadViewModule(initialUrl.tab).catch(() => {});
  }
  if (initialUrl.detailKey) loadViewModule('detail').catch(() => {});
  if (initialUrl.compareMode && initialUrl.compareKeys.length >= 2) loadViewModule('compare').catch(() => {});

  setState({ game: initialUrl.game });
  renderGameSwitch(getState());
  renderHeaderText(getState());
  syncThemeColor();
  renderTabs(getState());
  renderStage(stageUi, getState(), openSheet);
  renderView(getState());

  let manifest = null;
  try {
    manifest = await fetchManifest();
  } catch (_) {
    renderStaleBanner(ui.banner, null, null);
    if (getState().game !== 'retail') ui.banner.hidden = true;
    ui.refresh.disabled = false;
    setTimeout(() => location.reload(), AUTO_REFRESH.pollMs);
    setState({ bootError: true });
    return;
  }

  ui.refresh.disabled = false;
  lastCheckAt = Date.now();
  startAutoRefresh();
  const pickedGame = getState().game;
  const gameChanged = pickedGame !== initialUrl.game;
  applyUrl({
    ...initialUrl, game: pickedGame,
    detailKey: gameChanged ? null : initialUrl.detailKey,
  }, { load: true, extraPatch: { manifest } });
  urlReady = true;
  if (gameChanged || !TABS.some(t => t.id === initialUrl.tab)) normalizeUrl(getState());
  document.fonts?.ready?.then(() => fitPoster(ui.stage, ui.title));
}

boot();
