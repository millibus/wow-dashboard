// === Config ===
// Data source: hourly JSON snapshots in `data/` (built by scripts/build-snapshot.js).
// API_BASE is an optional live-API fallback for local dev when serving via the
// Express server (api/server.js). Leave '' on the public Pages site — snapshots
// are the source of truth there.
const API_BASE = '';

// Fetch a static snapshot first; fall back to the live API if available and
// the snapshot is missing (e.g. serving via Express before any snapshot exists).
async function fetchData(staticPath, apiPath) {
  try {
    const res = await fetch(`../data/${staticPath}`, { cache: 'no-cache' });
    if (res.ok) return res.json();
    if (!API_BASE && apiPath) throw new Error(`snapshot missing: ${staticPath} (${res.status})`);
  } catch (err) {
    if (!API_BASE || !apiPath) throw err;
  }
  const res = await fetch(`${API_BASE}${apiPath}`);
  if (!res.ok) throw new Error(`API error: ${res.status}`);
  return res.json();
}

// The snapshot age is the dashboard's health signal. A small grey "29d ago"
// is easy to miss — which is how a month of failed refreshes went unnoticed —
// so past a day the age is color-coded AND a banner is raised that says the
// pipeline itself is likely down.
const STALE_WARN_MS = 24 * 3600e3;
const STALE_ALERT_MS = 7 * 86400e3;
const ACTIONS_URL = 'https://github.com/millibus/wow-dashboard/actions/workflows/refresh-data.yml';

const UNREADABLE_MSG = 'The snapshot timestamp could not be read, so this data may be out of date.';

// Auto-refresh: an open, visible tab re-checks generated-at.json on this
// cadence and reloads the guild quietly (filters and view kept) only when the
// snapshot timestamp actually moved. The age label re-renders every minute so
// "Snapshot 5m ago" never goes stale on a tab left open.
const AUTO_REFRESH_MS = 5 * 60e3;
const AGE_TICK_MS = 60e3;
let snapshotTs = NaN;
let lastCheckAt = 0;

function fetchSnapshotTs() {
  return fetch('../data/generated-at.json', { cache: 'no-store' })
    .then(r => r.ok ? r.json() : null)
    .then(d => (d?.ts ? new Date(d.ts).getTime() : NaN));
}

function setSnapshotTimestamp() {
  lastCheckAt = Date.now();
  return fetchSnapshotTs()
    .then(ts => {
      snapshotTs = ts;
      renderSnapshotAge();
      return ts;
    })
    .catch(() => {
      showStaleBanner('alert', UNREADABLE_MSG);
      return NaN;
    });
}

function renderSnapshotAge() {
      const el = document.getElementById('last-updated');
      // A truthy but unparsable ts (NaN) must take the unreadable path, not
      // sail through every comparison as false and render "Snapshot NaNd ago"
      // with no warning at all — the exact silence this banner exists to end.
      const ts = snapshotTs;
      if (!Number.isFinite(ts)) {
        if (el) {
          el.textContent = 'Snapshot age unknown';
          el.classList.remove('is-stale');
          el.classList.add('is-alert');
        }
        showStaleBanner('alert', UNREADABLE_MSG);
        return;
      }
      const ageMs = Date.now() - ts;
      const mins = Math.round(ageMs / 60000);
      const label = mins < 1 ? 'just now'
        : mins < 60 ? `${mins}m ago`
        : mins < 1440 ? `${Math.round(mins / 60)}h ago`
        : `${Math.round(mins / 1440)}d ago`;
      if (el) {
        el.textContent = `Snapshot ${label}`;
        el.title = new Date(ts).toLocaleString();
        el.classList.toggle('is-stale', ageMs >= STALE_WARN_MS);
        el.classList.toggle('is-alert', ageMs >= STALE_ALERT_MS);
      }
      if (ageMs >= STALE_WARN_MS) {
        const days = Math.round(ageMs / 86400e3);
        const age = days >= 1 ? `${days} day${days === 1 ? '' : 's'}` : `${Math.round(ageMs / 3600e3)} hours`;
        showStaleBanner(ageMs >= STALE_ALERT_MS ? 'alert' : 'warn',
          `This data is ${age} old — the hourly refresh has not succeeded since then.`);
      } else {
        // Refresh and guild switch re-run this: a banner raised by an earlier
        // reading must come down once the data is fresh again.
        hideStaleBanner();
      }
}

// Quiet background check: reload only when a newer snapshot was published.
async function autoRefresh() {
  if (refreshing) return;
  const before = snapshotTs;
  const ts = await setSnapshotTimestamp();
  if (Number.isFinite(ts) && ts !== before) await refreshData({ quiet: true });
}

// Everything cached per snapshot is dropped so each tab refetches on demand.
function invalidateSnapshotCaches() {
  raidLoaded = false;
  raidData = null;
  collectionsCache = null;
  snapshotGen += 1;
}

let refreshing = false;
async function refreshData({ quiet = false } = {}) {
  if (refreshing) return;
  refreshing = true;
  const btn = document.getElementById('btn-refresh');
  if (btn && !quiet) {
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.classList.add('is-busy');
  }
  try {
    invalidateSnapshotCaches();
    await loadGuild(!quiet, { quiet });
  } finally {
    refreshing = false;
    if (btn) {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.classList.remove('is-busy');
    }
  }
}

function startAutoRefresh() {
  setInterval(renderSnapshotAge, AGE_TICK_MS);
  setInterval(() => {
    if (document.visibilityState === 'visible') autoRefresh();
  }, AUTO_REFRESH_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    renderSnapshotAge();
    if (Date.now() - lastCheckAt >= AUTO_REFRESH_MS) autoRefresh();
  });
  window.addEventListener('online', () => autoRefresh());
}

// Built with createElement/textContent — no interpolation of fetched values.
function showStaleBanner(level, message) {
  const banner = document.getElementById('stale-banner');
  if (!banner) return;
  banner.replaceChildren();
  banner.className = `stale-banner is-${level}`;
  // Announced to screen readers when it appears: 'alert' interrupts, 'status'
  // waits for a pause.
  banner.setAttribute('role', level === 'alert' ? 'alert' : 'status');
  banner.setAttribute('aria-atomic', 'true');
  banner.hidden = false;
  banner.append(document.createTextNode(`⚠ ${message} `));
  const link = document.createElement('a');
  link.href = ACTIONS_URL;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = 'Check the refresh workflow';
  banner.append(link);
}

function hideStaleBanner() {
  const banner = document.getElementById('stale-banner');
  if (!banner) return;
  banner.replaceChildren();
  banner.hidden = true;
  banner.className = 'stale-banner';
}

// Encode a value as a JS string literal that is safe INSIDE a double-quoted
// HTML attribute (the inline onclick handlers below). A name like Kel'thar
// used to break the handler outright; anything markup-shaped is escaped.
function jsArg(value) {
  return JSON.stringify(String(value))
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ============================
// OWNER MAP — edit this!
// Map character names (exact, case-sensitive) to their owner.
// Owner labels are intentionally anonymized (user1/user2/user3) on the
// public dashboard. Edit privately if you want personalized labels.
// ============================
const OWNER_MAP = {
  // user1's characters:
  'Sanicon': 'user1',
  'Harclive': 'user1',
  'Phenis': 'user1',
  'Blajarm': 'user1',
  'Potac': 'user1',
  'Wicken': 'user1',
  'Llisp': 'user1',
  'Quu': 'user1',
  'Hemahroid': 'user1',
  'Decillin': 'user1',
  'Colonic': 'user1',
  'Trashey': 'user1',
  'Gorgis': 'user1',
  'Babbang': 'user1',
  'Flachewlance': 'user1',
  'Thuun': 'user1',
  'Chargar': 'user1',
  'Asdan': 'user1',
  'Wetseamen': 'user1',

  // user2's characters:
  'Apocalypsic': 'user2',
  'Oathos': 'user2',
  'Incantation': 'user2',
  'Religious': 'user2',
  'Zeison': 'user2',
  'Stray': 'user2',

  // user3's characters:
  'Hollyballs': 'user3',
  'Darthfurball': 'user3',
  'Revän': 'user3',
  'Caedus': 'user3',
  'Jacobyy': 'user3',
  'Bbaronsamedi': 'user3',
  'Holyrevan': 'user3',
  'Krang': 'user3',
  'Necronomican': 'user3',
  'Pizo': 'user3',
  'Jeetkundo': 'user3',
  'Demonik': 'user3',
  'Alduen': 'user3',
  'Dendis': 'user3',
  // user1's Alliance characters (Riot Act):
  'Huejanus': 'user1',
  'Lumian': 'user1',
  // user3's Alliance characters (Riot Act):
  'Krisis': 'user3',
  'Grrumpy': 'user3',
  'Jacoby': 'user3',
  'Wolfsbane': 'user3',
  'Mechaminime': 'user3',
};

const OWNERS = ['user1', 'user2', 'user3'];

const OWNER_COLORS = {
  user1: '#a78bfa',
  user2: '#34d399',
  user3: '#f59e0b',
};

// WoW class colors
const CLASS_COLORS = {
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

// === Filter State ===
let allMembers = [];
let sortBy = 'ilvl';
let filterOwners = new Set(); // empty = all
let filterClasses = new Set();
let filterRaces = new Set();
let minLevel = 0;
let searchQuery = '';
let compareMode = false;
let compareSelection = [null, null];
let currentGuildSlug = 'deaths-edge';

// 'active' = owned characters logged in within ARCHIVE_THRESHOLD_DAYS
// 'archive' = owned characters that haven't logged in for that long (or never)
// 'all'     = every owned character regardless of last login
// Non-owned characters are never shown — the dashboard is scoped to the OWNER_MAP crew.
const ARCHIVE_THRESHOLD_DAYS = 30;
let viewScope = 'active';
// When the roster's data was current. "Active" is measured from here, not from
// the viewer's clock: otherwise a snapshot that stops refreshing slowly moves
// every character into the archive and the default view goes empty.
let rosterAsOf = NaN;

function isOwned(m) {
  return !!m.owner;
}

function isActiveByLogin(m) {
  if (!m.lastLogin) return false;
  const ref = Number.isFinite(rosterAsOf) ? rosterAsOf : Date.now();
  return (ref - m.lastLogin) < ARCHIVE_THRESHOLD_DAYS * 86400000;
}

function inViewScope(m) {
  if (!isOwned(m)) return false;
  if (viewScope === 'all') return true;
  return viewScope === 'active' ? isActiveByLogin(m) : !isActiveByLogin(m);
}

function scopedMembers() {
  return allMembers.filter(inViewScope);
}

// === Init ===
window.addEventListener('DOMContentLoaded', () => {
  loadFromURL();
  loadGuild(false);
  startAutoRefresh();

  // ESC closes any open modal
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      document.getElementById('modal')?.classList.add('hidden');
      document.getElementById('compare-modal')?.classList.add('hidden');
    }
  });

  // Back-to-top button
  const btn = document.createElement('button');
  btn.id = 'back-to-top';
  btn.innerHTML = '↑';
  btn.title = 'Back to top';
  btn.onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
  document.body.appendChild(btn);
  window.addEventListener('scroll', () => {
    btn.style.opacity = window.scrollY > 400 ? '1' : '0';
    btn.style.pointerEvents = window.scrollY > 400 ? 'auto' : 'none';
  });
});

function switchGuild(slug) {
  if (slug === currentGuildSlug) return;
  currentGuildSlug = slug;
  raidLoaded = false;
  raidData = null;
  // Update toggle buttons
  document.querySelectorAll('.guild-toggle-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.slug === slug);
  });
  // Update header title
  const titles = { 'deaths-edge': "Death's Edge", 'riot-act': 'Riot Act' };
  const subtitles = { 'deaths-edge': '🔴 Horde — Onyxia-US', 'riot-act': '🔵 Alliance — Onyxia-US' };
  const h1 = document.querySelector('h1');
  const sub = document.querySelector('.subtitle');
  if (h1) h1.textContent = titles[slug] || slug;
  if (sub) sub.textContent = subtitles[slug] || 'Onyxia-US';
  // Reset filters
  filterOwners = new Set();
  filterClasses = new Set();
  filterRaces = new Set();
  searchQuery = '';
  const searchEl = document.getElementById('search');
  if (searchEl) searchEl.value = '';
  updateURL();
  loadGuild(false);
}

function getOwner(name) {
  return OWNER_MAP[name] || null;
}

// `quiet`: a background refresh keeps the current cards on screen (no
// skeleton flash) and, if it fails, leaves them there rather than an error.
async function loadGuild(forceRefresh, { quiet = false } = {}) {
  try {
    if (!quiet) {
      document.getElementById('character-grid').innerHTML = `
        <div class="loading-grid">
          ${Array(8).fill('<div class="skeleton-card"></div>').join('')}
        </div>`;
      document.getElementById('guild-stats').innerHTML = '';
    }

    const data = await fetchData(
      `guild-${currentGuildSlug}.json`,
      `/api/guild?slug=${currentGuildSlug}${forceRefresh ? '&nocache=1' : ''}`,
    );

    allMembers = (data.members || []).map(m => ({
      ...m,
      owner: getOwner(m.name),
    }));
    rosterAsOf = Date.parse(data.lastUpdated || '');

    setSnapshotTimestamp();

    buildFilterOptions();
    renderGuildStats(data);
    filterAndRender();
    applyURLTab();
  } catch (err) {
    console.error(err);
    if (quiet) return;
    document.getElementById('character-grid').innerHTML =
      `<div class="empty-state">⚠️ Failed to load guild data.<br><small>${escapeHtml(err.message)}</small><br><br>
       <button class="btn-refresh" onclick="refreshData()">Retry</button></div>`;
  }
}

function buildFilterOptions() {
  // Status pills (Active / Archive / All) — counts use the OWNER_MAP crew only
  const owned = allMembers.filter(isOwned);
  const activeCount  = owned.filter(isActiveByLogin).length;
  const archiveCount = owned.length - activeCount;
  const statusEl = document.getElementById('filter-status');
  if (statusEl) {
    const pills = [
      ['active',  `Active`,  activeCount],
      ['archive', `Archive`, archiveCount],
      ['all',     `All`,     owned.length],
    ];
    statusEl.innerHTML = pills.map(([val, label, count]) => `
      <button class="filter-pill${viewScope === val ? ' active' : ''}" data-group="status" data-val="${val}" onclick="setViewScope('${val}', this)">
        ${label} <span class="pill-count">${count}</span>
      </button>`).join('');
  }

  // Owner / class / race pills are scoped to the current view
  const base = scopedMembers();

  const ownerEl = document.getElementById('filter-owners');
  ownerEl.innerHTML = `<button class="filter-pill active" data-group="owner" data-val="" onclick="toggleFilter('owner','',this)">All</button>` +
    OWNERS.map(o => {
      const count = base.filter(m => m.owner === o).length;
      if (count === 0) return '';
      return `<button class="filter-pill" data-group="owner" data-val="${o}" style="--pill-color:${OWNER_COLORS[o]}" onclick="toggleFilter('owner','${o}',this)">${o} <span class="pill-count">${count}</span></button>`;
    }).join('');

  const classes = [...new Set(base.map(m => m.className))].sort();
  const classEl = document.getElementById('filter-classes');
  classEl.innerHTML = classes.map(c => {
    const col = CLASS_COLORS[c] || '#c8a84b';
    const count = base.filter(m => m.className === c).length;
    return `<button class="filter-pill" data-group="class" data-val="${c}" style="--pill-color:${col}" onclick="toggleFilter('class','${c}',this)">${c} <span class="pill-count">${count}</span></button>`;
  }).join('');

  const races = [...new Set(base.map(m => m.race).filter(Boolean))].sort();
  const raceEl = document.getElementById('filter-races');
  raceEl.innerHTML = races.map(r => {
    const count = base.filter(m => m.race === r).length;
    return `<button class="filter-pill" data-group="race" data-val="${r}" onclick="toggleFilter('race','${r}',this)">${r} <span class="pill-count">${count}</span></button>`;
  }).join('');

  // Sort select
  const sortEl = document.getElementById('sort-select');
  sortEl.value = sortBy;

  // Restore active pill states from URL-loaded filter sets
  filterOwners.forEach(v => {
    const btn = document.querySelector(`[data-group="owner"][data-val="${v}"]`);
    if (btn) { btn.classList.add('active'); document.querySelector('[data-group="owner"][data-val=""]')?.classList.remove('active'); }
  });
  filterClasses.forEach(v => {
    document.querySelector(`[data-group="class"][data-val="${v}"]`)?.classList.add('active');
  });
  filterRaces.forEach(v => {
    document.querySelector(`[data-group="race"][data-val="${v}"]`)?.classList.add('active');
  });
  if (searchQuery) {
    const searchEl = document.getElementById('search');
    if (searchEl) searchEl.value = searchQuery;
  }
  if (minLevel > 0) {
    document.querySelector(`.level-btn[data-val="${minLevel}"]`)?.classList.add('active');
    document.querySelector('.level-btn[data-val="0"]')?.classList.remove('active');
  }
}

function toggleFilter(group, val, btn) {
  if (group === 'owner') {
    if (val === '') {
      filterOwners.clear();
      document.querySelectorAll('[data-group="owner"]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    } else {
      document.querySelector('[data-group="owner"][data-val=""]').classList.remove('active');
      if (filterOwners.has(val)) {
        filterOwners.delete(val);
        btn.classList.remove('active');
        if (filterOwners.size === 0) document.querySelector('[data-group="owner"][data-val=""]').classList.add('active');
      } else {
        filterOwners.add(val);
        btn.classList.add('active');
      }
    }
  } else if (group === 'class') {
    if (filterClasses.has(val)) {
      filterClasses.delete(val);
      btn.classList.remove('active');
    } else {
      filterClasses.add(val);
      btn.classList.add('active');
    }
  } else if (group === 'race') {
    if (filterRaces.has(val)) {
      filterRaces.delete(val);
      btn.classList.remove('active');
    } else {
      filterRaces.add(val);
      btn.classList.add('active');
    }
  }
  filterAndRender();
  updateURL();
}

function clearFilters() {
  filterOwners.clear();
  filterClasses.clear();
  filterRaces.clear();
  minLevel = 0;
  searchQuery = '';
  document.getElementById('search').value = '';
  document.querySelectorAll('.filter-pill').forEach(b => b.classList.remove('active'));
  const allOwnerBtn = document.querySelector('[data-group="owner"][data-val=""]');
  if (allOwnerBtn) allOwnerBtn.classList.add('active');
  // Restore Status pill highlight after the wholesale removal above
  document.querySelectorAll('[data-group="status"]').forEach(b => {
    b.classList.toggle('active', b.dataset.val === viewScope);
  });
  filterAndRender();
  updateURL();
}

function setViewScope(scope, btn) {
  if (!['active', 'archive', 'all'].includes(scope)) return;
  viewScope = scope;
  // Owner / class / race filters can become incompatible with the new scope
  // (e.g. an owner with zero archived chars). Clear them for predictability.
  filterOwners.clear();
  filterClasses.clear();
  filterRaces.clear();
  document.querySelectorAll('[data-group="status"]').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  buildFilterOptions();
  filterAndRender();
  updateURL();
}

let searchDebounce;
function onSearch(val) {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    searchQuery = val.toLowerCase();
    filterAndRender();
    updateURL();
  }, 400);
}

function onSortChange(val) {
  sortBy = val;
  filterAndRender();
  updateURL();
}

function onLevelFilter(val, btn) {
  minLevel = parseInt(val);
  document.querySelectorAll('.level-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  filterAndRender();
  updateURL();
}

function renderGuildStats(data) {
  const members = scopedMembers();
  const maxLevel = members.filter(m => m.level >= 80);
  const avgIlvl = maxLevel.length
    ? Math.round(maxLevel.filter(m => m.averageIlvl > 0).reduce((a, m) => a + m.averageIlvl, 0) / maxLevel.filter(m => m.averageIlvl > 0).length)
    : 0;
  const topIlvl = members.length ? Math.max(...members.map(m => m.averageIlvl || 0)) : 0;
  const classes = [...new Set(members.map(m => m.className))].length;

  document.getElementById('guild-stats').innerHTML = `
    <div class="guild-stat"><span class="guild-stat-label">Members</span><span class="guild-stat-value">${members.length}</span></div>
    <div class="guild-stat"><span class="guild-stat-label">Level 80+</span><span class="guild-stat-value">${maxLevel.length}</span></div>
    <div class="guild-stat"><span class="guild-stat-label">Avg ilvl (80+)</span><span class="guild-stat-value">${avgIlvl || '—'}</span></div>
    <div class="guild-stat"><span class="guild-stat-label">Top ilvl</span><span class="guild-stat-value">${topIlvl || '—'}</span></div>
    <div class="guild-stat"><span class="guild-stat-label">Classes</span><span class="guild-stat-value">${classes}</span></div>
  `;
}

function renderActiveChips(filtered, total) {
  const chips = [];

  if (filterOwners.size > 0) {
    filterOwners.forEach(o => chips.push(`<span class="chip" style="--chip-color:${OWNER_COLORS[o]}">${o} <span onclick="toggleFilter('owner','${o}', document.querySelector('[data-group=owner][data-val=${o}]'))" class="chip-x">×</span></span>`));
  }
  if (filterClasses.size > 0) {
    filterClasses.forEach(c => {
      const col = CLASS_COLORS[c] || '#c8a84b';
      chips.push(`<span class="chip" style="--chip-color:${col}">${c} <span class="chip-x" onclick="filterClasses.delete('${c}');document.querySelector('[data-group=class][data-val=\\\"${c}\\\"]').classList.remove('active');filterAndRender()">×</span></span>`);
    });
  }
  if (filterRaces.size > 0) {
    filterRaces.forEach(r => chips.push(`<span class="chip">${r} <span class="chip-x" onclick="filterRaces.delete('${r}');document.querySelector('[data-group=race][data-val=\\\"${r}\\\"]').classList.remove('active');filterAndRender()">×</span></span>`));
  }
  if (searchQuery) {
    chips.push(`<span class="chip">🔍 "${searchQuery}" <span class="chip-x" onclick="searchQuery='';document.getElementById('search').value='';filterAndRender()">×</span></span>`);
  }
  if (minLevel > 0) {
    chips.push(`<span class="chip">Level ${minLevel}+ <span class="chip-x" onclick="minLevel=0;document.querySelectorAll('.level-btn').forEach(b=>b.classList.remove('active'));document.querySelector('.level-btn').classList.add('active');filterAndRender()">×</span></span>`);
  }

  const hasFilters = chips.length > 0;
  document.getElementById('active-chips').innerHTML = `
    <span class="result-count">${filtered} of ${total} characters</span>
    ${chips.join('')}
    ${hasFilters ? `<button class="clear-all-btn" onclick="clearFilters()">Clear all</button>` : ''}
  `;
}

function filterAndRender() {
  let filtered = scopedMembers().filter(m => {
    if (m.level < minLevel) return false;
    if (filterOwners.size > 0 && !filterOwners.has(m.owner)) return false;
    if (filterClasses.size > 0 && !filterClasses.has(m.className)) return false;
    if (filterRaces.size > 0 && !filterRaces.has(m.race)) return false;
    if (searchQuery) {
      const q = searchQuery;
      if (
        !m.name.toLowerCase().includes(q) &&
        !(m.className||'').toLowerCase().includes(q) &&
        !(m.spec||'').toLowerCase().includes(q) &&
        !(m.race||'').toLowerCase().includes(q)
      ) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (sortBy === 'ilvl') return (b.averageIlvl || 0) - (a.averageIlvl || 0);
    if (sortBy === 'level') return (b.level || 0) - (a.level || 0);
    if (sortBy === 'name') return a.name.localeCompare(b.name);
    if (sortBy === 'class') return (a.className || '').localeCompare(b.className || '');
    if (sortBy === 'race') return (a.race || '').localeCompare(b.race || '');
    if (sortBy === 'owner') return (a.owner || 'zzz').localeCompare(b.owner || 'zzz');
    return 0;
  });

  renderActiveChips(filtered.length, scopedMembers().length);
  const grid = document.getElementById('character-grid');
  if (!filtered.length) {
    grid.innerHTML = '<div class="empty-state">No characters match your filters.<br><small><a href="#" onclick="clearFilters();return false">Clear filters</a></small></div>';
    return;
  }
  grid.innerHTML = filtered.map(m => renderCard(m)).join('');
}

function renderCard(m) {
  const color = CLASS_COLORS[m.className] || '#c8a84b';
  const isSelected = compareSelection.includes(m.name);
  const selectedClass = isSelected ? 'compare-selected' : '';
  const stats = m.stats || {};
  const owner = m.owner;
  const ownerColor = owner ? OWNER_COLORS[owner] : null;

  const statBars = [
    { label: 'Crit', val: stats.crit || 0, cls: 'bar-crit', max: 40 },
    { label: 'Haste', val: stats.haste || 0, cls: 'bar-haste', max: 40 },
    { label: 'Mastery', val: stats.mastery || 0, cls: 'bar-mastery', max: 80 },
    { label: 'Vers', val: stats.vers || 0, cls: 'bar-vers', max: 30 },
  ];

  const barsHtml = statBars.map(s => `
    <div class="stat-bar-row">
      <span class="stat-bar-label">${s.label}</span>
      <div class="stat-bar-track">
        <div class="stat-bar-fill ${s.cls}" style="width:${Math.min(100, (s.val / s.max) * 100)}%"></div>
      </div>
      <span class="stat-bar-value">${s.val}%</span>
    </div>`).join('');

  const clickAction = compareMode
    ? `onclick="selectForCompare(${jsArg(m.name)}, ${jsArg(m.realm)})"`
    : `onclick="openDetail(${jsArg(m.name)}, ${jsArg(m.realm)})"`;

  const portraitHtml = m.avatarUrl
    ? `<img src="${m.avatarUrl}" alt="${m.name}" loading="lazy" onerror="this.parentNode.innerHTML='<div class=\\'card-portrait-placeholder\\'>⚔</div>'">`
    : `<div class="card-portrait-placeholder">⚔</div>`;

  const fullBodyAttr = m.mainRawUrl ? `data-fullbody="${m.mainRawUrl}"` : '';

  const textColor = ['#FFFFFF', '#AAD372', '#FFF468'].includes(color) ? '#111' : '#fff';

  return `
    <div class="char-card ${selectedClass}" style="--class-color:${color}" ${clickAction} ${fullBodyAttr} onmouseenter="showFullBody(this)" onmouseleave="hideFullBody()">
      <div class="card-body">
        <div class="card-portrait">${portraitHtml}</div>
        <div class="card-info">
          <div class="char-name">${m.name}</div>
          ${m.title ? `<div class="char-title-text">${m.title}</div>` : ''}
          <div class="card-badges">
            <span class="badge badge-level">L${m.level}</span>
            <span class="badge badge-class" style="background:${color};color:${textColor}">${m.className}</span>
            ${m.spec ? `<span class="badge badge-spec">${m.spec}</span>` : ''}
          </div>
          ${m.race ? `<div style="font-size:0.62rem;color:var(--text-dim);margin-top:1px">${m.race}</div>` : ''}
          ${owner ? `<div class="char-owner" style="color:${ownerColor}">● ${owner}</div>` : ''}
          <div class="card-ilvl-block" style="margin-top:auto">
            <span class="char-ilvl">${m.averageIlvl || '—'}</span>
            <span class="char-ilvl-label">avg ilvl</span>
          </div>
        </div>
      </div>
      <div class="card-stats">${barsHtml}</div>
    </div>`;
}

// === View Switching ===
let currentView = 'roster';
let lbOwnerFilter = '';
let readinessOwnerFilter = '';
let readinessRiskFilter = '';

// === Readiness Radar ===
function buildReadinessOwnerFilter() {
  const el = document.getElementById('readiness-owner-filter');
  if (!el) return;
  const btns = [['', 'All'], ...OWNERS.map(o => [o, o])];
  el.innerHTML = btns.map(([val, label]) => {
    const col = val ? `style="--pill-color:${OWNER_COLORS[val]}"` : '';
    const active = readinessOwnerFilter === val ? 'active' : '';
    return `<button class="filter-pill ${active}" ${col} onclick="setReadinessOwner('${val}', this)">${label}</button>`;
  }).join('');
}

function setReadinessOwner(val, btn) {
  readinessOwnerFilter = val;
  document.querySelectorAll('#readiness-owner-filter .filter-pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderReadiness();
  updateURL();
}

function setReadinessRisk(val, btn) {
  readinessRiskFilter = val;
  document.querySelectorAll('#readiness-risk-filter .filter-pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderReadiness();
  updateURL();
}

function getReadiness(member) {
  const equipment = member.equipment || [];
  const lifeStats = member.lifeStats || {};
  const emptySockets = equipment.filter(i => i.hasEmptySocket).length;
  const enchanted = equipment.filter(i => i.enchantCount > 0).length;
  const enchantRatio = equipment.length ? enchanted / equipment.length : 0;
  const ilvl = member.averageIlvl || 0;
  const content = (lifeStats.dungeonsEntered || 0) + (lifeStats.raidsEntered || 0) + (lifeStats.delvesCompleted || 0);
  const bossKills = lifeStats.bossesDefeated || 0;

  const ilvlScore = Math.min(45, Math.max(0, (ilvl - 520) / 3));
  const prepScore = Math.max(0, 25 - (emptySockets * 8)) + Math.round(enchantRatio * 10);
  const activityScore = Math.min(20, Math.round(content / 40) + Math.round(bossKills / 15));
  const levelPenalty = member.level >= 80 ? 0 : 25;
  const score = Math.max(0, Math.min(100, Math.round(ilvlScore + prepScore + activityScore - levelPenalty)));

  let risk = 'risk';
  if (score >= 80) risk = 'ready';
  else if (score >= 60) risk = 'watch';

  const actions = [];
  if (member.level < 80) actions.push(`Level to 80 first (${member.level || 0}/80)`);
  if (ilvl && ilvl < 610) actions.push(`Gear up: avg ilvl ${ilvl}`);
  if (emptySockets) actions.push(`${emptySockets} empty socket${emptySockets > 1 ? 's' : ''}`);
  if (equipment.length && enchantRatio < 0.25) actions.push('Check missing enchants');
  if (!content) actions.push('No recent dungeon/raid/delve signal');
  if (!actions.length) actions.push('Ready enough — review raid gaps next');

  return { score, risk, emptySockets, enchantRatio, content, bossKills, actions };
}

function renderReadiness() {
  const grid = document.getElementById('readiness-grid');
  const summary = document.getElementById('readiness-summary');
  if (!grid || !summary) return;

  document.querySelectorAll('#readiness-risk-filter .filter-pill').forEach(btn => {
    const onclick = btn.getAttribute('onclick') || '';
    const matches = readinessRiskFilter ? onclick.includes(`'${readinessRiskFilter}'`) : onclick.includes("''");
    btn.classList.toggle('active', matches);
  });

  let rows = scopedMembers().map(m => ({ ...m, readiness: getReadiness(m) }));
  if (readinessOwnerFilter) rows = rows.filter(m => m.owner === readinessOwnerFilter);
  if (readinessRiskFilter) rows = rows.filter(m => m.readiness.risk === readinessRiskFilter);
  rows.sort((a, b) => b.readiness.score - a.readiness.score || (b.averageIlvl || 0) - (a.averageIlvl || 0));

  const allScores = scopedMembers().map(m => getReadiness(m));
  const ready = allScores.filter(r => r.risk === 'ready').length;
  const watch = allScores.filter(r => r.risk === 'watch').length;
  const risk = allScores.filter(r => r.risk === 'risk').length;
  const avg = allScores.length ? Math.round(allScores.reduce((s, r) => s + r.score, 0) / allScores.length) : 0;
  summary.innerHTML = `
    <div><span>${avg}</span><small>avg score</small></div>
    <div><span>${ready}</span><small>ready</small></div>
    <div><span>${watch}</span><small>watch</small></div>
    <div><span>${risk}</span><small>at risk</small></div>`;

  if (!rows.length) {
    grid.innerHTML = '<div class="empty-state" style="padding:60px;text-align:center;color:var(--text-dim)">No characters match the readiness filters.</div>';
    return;
  }

  grid.innerHTML = rows.map(m => {
    const r = m.readiness;
    const color = CLASS_COLORS[m.className] || '#c8a84b';
    const owner = m.owner;
    const ownerColor = owner ? OWNER_COLORS[owner] : 'var(--text-dim)';
    const riskLabel = r.risk === 'ready' ? 'Ready' : r.risk === 'watch' ? 'Watch' : 'At risk';
    const riskIcon = r.risk === 'ready' ? '✅' : r.risk === 'watch' ? '⚠️' : '🚨';
    const actions = r.actions.slice(0, 3).map(a => `<li>${a}</li>`).join('');
    return `
      <div class="readiness-card readiness-${r.risk}" style="--class-color:${color}" onclick="openDetail(${jsArg(m.name)}, ${jsArg(m.realm || 'onyxia')})">
        <div class="readiness-score-ring"><span>${r.score}</span><small>/100</small></div>
        <div class="readiness-card-main">
          <div class="readiness-card-top">
            <div>
              <div class="readiness-name" style="color:${color}">${m.name}</div>
              <div class="readiness-meta">L${m.level} ${m.spec || ''} ${m.className} · ilvl ${m.averageIlvl || '—'}</div>
            </div>
            <div class="readiness-status">${riskIcon} ${riskLabel}</div>
          </div>
          <div class="readiness-bars">
            <div><label>Gear</label><span><i style="width:${Math.min(100, ((m.averageIlvl || 0) - 520) / 1.2)}%"></i></span></div>
            <div><label>Prep</label><span><i style="width:${Math.max(0, Math.min(100, 100 - r.emptySockets * 25))}%"></i></span></div>
            <div><label>Activity</label><span><i style="width:${Math.min(100, r.content / 5)}%"></i></span></div>
          </div>
          <div class="readiness-foot">
            <span style="color:${ownerColor}">${owner ? `● ${owner}` : '● unassigned'}</span>
            <span>${r.emptySockets} empty sockets</span>
            <span>${r.bossKills.toLocaleString()} boss kills</span>
          </div>
          <ul class="readiness-actions">${actions}</ul>
        </div>
      </div>`;
  }).join('');
}

function switchView(view) {
  currentView = view;
  document.getElementById('view-roster').classList.toggle('hidden', view !== 'roster');
  document.getElementById('view-readiness').classList.toggle('hidden', view !== 'readiness');
  document.getElementById('view-leaderboard').classList.toggle('hidden', view !== 'leaderboard');
  document.getElementById('view-raids').classList.toggle('hidden', view !== 'raids');
  document.getElementById('view-pets').classList.toggle('hidden', view !== 'pets');
  document.getElementById('view-mounts').classList.toggle('hidden', view !== 'mounts');
  document.getElementById('active-chips').classList.toggle('hidden', view !== 'roster');
  // Hide roster filter bar on non-roster tabs
  const filterBar = document.getElementById('filter-bar');
  if (filterBar) filterBar.classList.toggle('hidden', view !== 'roster');
  document.getElementById('tab-roster').classList.toggle('active', view === 'roster');
  document.getElementById('tab-readiness').classList.toggle('active', view === 'readiness');
  document.getElementById('tab-leaderboard').classList.toggle('active', view === 'leaderboard');
  document.getElementById('tab-raids').classList.toggle('active', view === 'raids');
  document.getElementById('tab-pets').classList.toggle('active', view === 'pets');
  document.getElementById('tab-mounts').classList.toggle('active', view === 'mounts');
  if (view === 'readiness') { buildReadinessOwnerFilter(); renderReadiness(); }
  if (view === 'leaderboard') { buildLbOwnerFilter(); renderLeaderboard(); }
  if (view === 'raids') { initRaids(); }
  if (view === 'pets') { buildPetsCharSelect(); }
  if (view === 'mounts') { buildMountsCharSelect(); }
  updateURL();
}

function buildLbOwnerFilter() {
  const el = document.getElementById('lb-owner-filter');
  if (!el || el.childNodes.length > 0) return;
  const btns = [['', 'All'], ...OWNERS.map(o => [o, o])];
  el.innerHTML = btns.map(([val, label]) => {
    const col = val ? `style="--pill-color:${OWNER_COLORS[val]}"` : '';
    const active = lbOwnerFilter === val ? 'active' : '';
    return `<button class="filter-pill ${active}" ${col} onclick="setLbOwner('${val}', this)">${label}</button>`;
  }).join('');
}

function setLbOwner(val, btn) {
  lbOwnerFilter = val;
  document.querySelectorAll('#lb-owner-filter .filter-pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderLeaderboard();
  updateURL();
}

function renderContentLeaderboard(members) {
  const sorted = [...members].map(m => {
    const ls = m.lifeStats || {};
    const dungeons = ls.dungeonsEntered || 0;
    const bosses = ls.bossesDefeated || 0;
    const delves = ls.delvesCompleted || 0;
    const raids = ls.raidsEntered || 0;
    return { ...m, dungeons, bosses, delves, raids, total: dungeons + delves + raids };
  }).sort((a, b) => b.total - a.total);

  const rows = sorted.map((m, i) => {
    const color = CLASS_COLORS[m.className] || '#c8a84b';
    const owner = m.owner;
    const ownerColor = owner ? OWNER_COLORS[owner] : null;
    const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i+1}`;
    const portrait = m.avatarUrl
      ? `<img src="${m.avatarUrl}" alt="" class="lb-avatar" loading="lazy">`
      : `<div class="lb-avatar-placeholder" style="color:${color}">⚔</div>`;
    return `
      <tr class="lb-row" onclick="openDetail(${jsArg(m.name)}, ${jsArg(m.realm || 'onyxia')})">
        <td class="lb-rank">${medal}</td>
        <td class="lb-char">
          ${portrait}
          <div>
            <div class="lb-name" style="color:${color}">${m.name}</div>
            <div class="lb-sub">${m.spec || ''} ${m.className}</div>
          </div>
        </td>
        <td class="lb-owner-cell">${owner ? `<span style="color:${ownerColor};font-weight:700">● ${owner}</span>` : '<span style="color:var(--text-dim)">—</span>'}</td>
        <td class="content-cell">${m.dungeons > 0 ? m.dungeons.toLocaleString() : '<span style="color:var(--text-dim)">—</span>'}</td>
        <td class="content-cell">${m.bosses > 0 ? m.bosses.toLocaleString() : '<span style="color:var(--text-dim)">—</span>'}</td>
        <td class="content-cell">${m.raids > 0 ? m.raids.toLocaleString() : '<span style="color:var(--text-dim)">—</span>'}</td>
        <td class="content-cell">${m.delves > 0 ? m.delves.toLocaleString() : '<span style="color:var(--text-dim)">—</span>'}</td>
        <td class="content-cell content-total" style="color:${color}">${m.total > 0 ? m.total.toLocaleString() : '—'}</td>
      </tr>`;
  }).join('');

  document.getElementById('leaderboard-table').innerHTML = `
    <table class="lb-table">
      <thead>
        <tr>
          <th class="lb-rank-hd">#</th>
          <th>Character</th>
          <th>Owner</th>
          <th>Dungeons</th>
          <th>Boss Kills</th>
          <th>Raids</th>
          <th>Delves</th>
          <th>Total</th>
        </tr>
      </thead>
      <tbody>${rows || '<tr><td colspan="8" style="text-align:center;padding:40px;color:var(--text-dim)">No data</td></tr>'}</tbody>
    </table>`;
}

function renderLeaderboard() {
  const cat = document.getElementById('lb-category')?.value || 'ilvl';
  let members = scopedMembers();
  if (lbOwnerFilter) members = members.filter(m => m.owner === lbOwnerFilter);

  if (cat === 'content') { renderContentLeaderboard(members); return; }

  const LIFESTATS_CATS = ['totalDeaths','killingBlows','creaturesKilled','crittersKilled',
    'questsAbandoned','questsCompleted','honorableKills','deathsFromFalling','flightPaths'];

  const getValue = (m) => {
    const s = m.stats || {};
    const ls = m.lifeStats || {};
    switch(cat) {
      case 'ilvl': return m.averageIlvl || 0;
      case 'level': return m.level || 0;
      case 'health': return s.health || 0;
      case 'crit': return s.crit || 0;
      case 'haste': return s.haste || 0;
      case 'mastery': return s.mastery || 0;
      case 'vers': return s.vers || 0;
      case 'armor': return s.armor || 0;
      case 'achievement': return m.achievementPoints || 0;
      default: return ls[cat] || 0;
    }
  };

  const formatVal = (m) => {
    const v = getValue(m);
    if (['crit','haste','mastery','vers'].includes(cat)) return `${v}%`;
    if (['health','armor'].includes(cat)) return v.toLocaleString();
    if (LIFESTATS_CATS.includes(cat) && v === 0) return '—';
    return v ? v.toLocaleString() : '—';
  };

  members.sort((a, b) => getValue(b) - getValue(a));

  const categoryLabels = {
    ilvl: '⚔ Avg ilvl', level: '📊 Level', health: '❤️ Health',
    crit: '🎯 Crit', haste: '⚡ Haste', mastery: '🔵 Mastery',
    vers: '🛡 Vers', armor: '🪖 Armor', achievement: '🏅 Achievements',
    totalDeaths: '💀 Total Deaths', killingBlows: '⚔️ Killing Blows',
    creaturesKilled: '🗡️ Creatures Killed', crittersKilled: '🐿️ Critters Killed',
    questsAbandoned: '📜 Quests Abandoned', questsCompleted: '✅ Quests Completed',
    honorableKills: '🏹 Honorable Kills', deathsFromFalling: '🪂 Deaths from Falling',
    flightPaths: '✈️ Flight Paths'
  };

  const maxVal = Math.max(...members.map(m => getValue(m))) || 1;

  const rows = members.map((m, i) => {
    const color = CLASS_COLORS[m.className] || '#c8a84b';
    const owner = m.owner;
    const ownerColor = owner ? OWNER_COLORS[owner] : null;
    const val = getValue(m);
    const pct = Math.round((val / maxVal) * 100);
    const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i+1}`;
    const portraitHtml = m.avatarUrl
      ? `<img src="${m.avatarUrl}" alt="" class="lb-avatar" loading="lazy">`
      : `<div class="lb-avatar-placeholder" style="color:${color}">⚔</div>`;

    return `
      <tr class="lb-row" onclick="openDetail(${jsArg(m.name)}, ${jsArg(m.realm || 'onyxia')})">
        <td class="lb-rank">${medal}</td>
        <td class="lb-char">
          ${portraitHtml}
          <div>
            <div class="lb-name" style="color:${color}">${m.name}</div>
            <div class="lb-sub">${m.spec || ''} ${m.className}</div>
          </div>
        </td>
        <td class="lb-owner-cell">${owner ? `<span style="color:${ownerColor};font-weight:700">● ${owner}</span>` : '<span style="color:var(--text-dim)">—</span>'}</td>
        <td class="lb-val-cell">
          <div class="lb-bar-row">
            <div class="lb-bar-track"><div class="lb-bar-fill" style="width:${pct}%;background:${color}"></div></div>
            <span class="lb-val">${formatVal(m)}</span>
          </div>
        </td>
      </tr>`;
  }).join('');

  document.getElementById('leaderboard-table').innerHTML = `
    <table class="lb-table">
      <thead>
        <tr>
          <th class="lb-rank-hd">#</th>
          <th>Character</th>
          <th>Owner</th>
          <th>${categoryLabels[cat]}</th>
        </tr>
      </thead>
      <tbody>${rows || '<tr><td colspan="4" style="text-align:center;padding:40px;color:var(--text-dim)">No characters found</td></tr>'}</tbody>
    </table>`;
}

// === Full Body Hover ===
let hoverTimeout;
function showFullBody(card) {
  const url = card.getAttribute('data-fullbody');
  if (!url) return;
  clearTimeout(hoverTimeout);
  hoverTimeout = setTimeout(() => {
    let tip = document.getElementById('fullbody-tip');
    if (!tip) {
      tip = document.createElement('div');
      tip.id = 'fullbody-tip';
      tip.className = 'fullbody-tip';
      document.body.appendChild(tip);
    }
    tip.innerHTML = `<img src="${url}" alt="Full render" onerror="this.parentNode.style.display='none'">`;
    tip.style.display = 'block';

    const rect = card.getBoundingClientRect();
    const tipW = 200;
    let left = rect.right + 10;
    if (left + tipW > window.innerWidth) left = rect.left - tipW - 10;
    tip.style.left = `${left + window.scrollX}px`;
    tip.style.top = `${rect.top + window.scrollY}px`;
  }, 300);
}

function hideFullBody() {
  clearTimeout(hoverTimeout);
  const tip = document.getElementById('fullbody-tip');
  if (tip) tip.style.display = 'none';
}

// === Detail Modal ===
async function openDetail(name, realm) {
  const modal = document.getElementById('modal');
  const body = document.getElementById('modal-body');
  modal.classList.remove('hidden');
  body.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text-dim)">Loading...</div>';

  try {
    let c = allMembers.find(m =>
      m.name === name && (m.realm || 'Onyxia').toLowerCase() === (realm || 'onyxia').toLowerCase(),
    );
    if (!c && API_BASE) {
      const res = await fetch(`${API_BASE}/api/character/${encodeURIComponent(realm)}/${encodeURIComponent(name)}`);
      if (!res.ok) throw new Error(`${res.status}`);
      c = await res.json();
    }
    if (!c) throw new Error('character not found in snapshot');
    c.owner = getOwner(c.name);
    body.innerHTML = renderDetail(c);
  } catch (err) {
    body.innerHTML = `<div style="text-align:center;padding:40px;color:#e74c3c">Failed to load character: ${err.message}</div>`;
  }
}

function renderDetail(c) {
  const color = CLASS_COLORS[c.className] || '#c8a84b';
  const s = c.stats || {};
  const owner = c.owner;
  const ownerColor = owner ? OWNER_COLORS[owner] : null;

  const gearRows = (c.equipment || []).map(item => {
    const qClass = `q-${item.quality.replace(' ', '')}`;
    const socketWarn = item.hasEmptySocket ? '<span class="socket-warn">⚠</span>' : '';
    return `<tr>
      <td style="color:var(--text-dim)">${item.slot}</td>
      <td class="${qClass}">${item.name}${socketWarn}</td>
      <td class="ilvl-cell ${qClass}">${item.ilvl}</td>
      <td style="color:var(--text-dim)">${item.quality}</td>
    </tr>`;
  }).join('');

  return `
    <div class="detail-header">
      <div style="border-left:4px solid ${color};padding-left:14px;flex:1">
        <div class="detail-name">${c.name}</div>
        ${c.title ? `<div class="detail-title">${c.title}</div>` : ''}
        <div class="detail-meta">
          <span class="badge badge-level">L${c.level}</span>
          <span class="badge badge-class" style="background:${color};color:#000">${c.className}</span>
          ${c.spec ? `<span class="badge badge-spec">${c.spec}</span>` : ''}
          <span class="badge" style="background:rgba(255,255,255,0.05);color:var(--text-dim)">${c.race}</span>
          <span class="badge" style="background:rgba(255,255,255,0.05);color:var(--text-dim)">${c.faction}</span>
          ${owner ? `<span class="badge" style="background:rgba(255,255,255,0.05);color:${ownerColor}">👤 ${owner}</span>` : ''}
        </div>
        ${c.achievementPoints ? `<div style="font-size:0.7rem;color:var(--text-dim);margin-top:6px">🏆 ${c.achievementPoints.toLocaleString()} achievement points</div>` : ''}
        <a href="https://worldofwarcraft.blizzard.com/en-us/character/us/${encodeURIComponent((c.realm||'onyxia').toLowerCase())}/${encodeURIComponent(c.name.toLowerCase())}" target="_blank" rel="noopener" style="display:inline-block;margin-top:8px;font-size:0.72rem;color:var(--gold);text-decoration:none;border:1px solid var(--gold);padding:2px 10px;border-radius:4px;opacity:0.8" onmouseover="this.style.opacity='1'" onmouseout="this.style.opacity='0.8'">⚔ View on Armory ↗</a>
      </div>
      <div style="text-align:right">
        <div class="detail-ilvl">${c.averageIlvl || '—'}</div>
        <div class="detail-ilvl-label">avg ilvl</div>
      </div>
    </div>

    <div class="section-title">Combat Stats</div>
    <div class="stats-grid">
      <div class="stat-box"><div class="stat-box-label">Health</div><div class="stat-box-value">${(s.health || 0).toLocaleString()}</div></div>
      <div class="stat-box"><div class="stat-box-label">Primary Stat</div><div class="stat-box-value">${Math.max(s.strength||0, s.agility||0, s.intellect||0).toLocaleString()}</div></div>
      <div class="stat-box" style="border-color:#e74c3c44"><div class="stat-box-label">Crit</div><div class="stat-box-value" style="color:#e74c3c">${s.crit}%</div></div>
      <div class="stat-box" style="border-color:#f39c1244"><div class="stat-box-label">Haste</div><div class="stat-box-value" style="color:#f39c12">${s.haste}%</div></div>
      <div class="stat-box" style="border-color:#3498db44"><div class="stat-box-label">Mastery</div><div class="stat-box-value" style="color:#3498db">${s.mastery}%</div></div>
      <div class="stat-box" style="border-color:#2ecc7144"><div class="stat-box-label">Versatility</div><div class="stat-box-value" style="color:#2ecc71">${s.vers}%</div></div>
      <div class="stat-box"><div class="stat-box-label">Armor</div><div class="stat-box-value">${(s.armor || 0).toLocaleString()}</div></div>
    </div>

    <div class="section-title">Equipped Gear</div>
    <table class="gear-table">
      <thead><tr>
        <th>Slot</th><th>Item</th><th>ilvl</th><th>Quality</th>
      </tr></thead>
      <tbody>${gearRows}</tbody>
    </table>
    ${(c.equipment || []).some(i => i.hasEmptySocket) ? '<div style="margin-top:10px;font-size:0.75rem;color:#ffeb3b">⚠ Empty gem sockets detected — free stat gains available!</div>' : ''}

    ${renderLifeStats(c.lifeStats)}
  `;
}

function renderLifeStats(ls) {
  if (!ls) return '';
  const stats = [
    { label: '💀 Total Deaths', val: ls.totalDeaths, note: ls.deathsFromFalling ? `(${ls.deathsFromFalling} from falling 🪂)` : '' },
    { label: '⚔️ Killing Blows', val: ls.killingBlows },
    { label: '🗡️ Creatures Killed', val: ls.creaturesKilled },
    { label: '🐿️ Critters Killed', val: ls.crittersKilled },
    { label: '✅ Quests Completed', val: ls.questsCompleted },
    { label: '📜 Quests Abandoned', val: ls.questsAbandoned },
    { label: '🏹 Honorable Kills', val: ls.honorableKills },
    { label: '✈️ Flight Paths', val: ls.flightPaths },
    { label: '🏠 Times Hearthed', val: ls.timesHearthed },
  ].filter(s => s.val > 0);
  if (!stats.length) return '';

  return `
    <div class="section-title">Life Stats</div>
    <div class="stats-grid">
      ${stats.map(s => `
        <div class="stat-box">
          <div class="stat-box-label">${s.label}</div>
          <div class="stat-box-value">${s.val.toLocaleString()} ${s.note ? `<span style="font-size:0.7rem;color:var(--text-dim)">${s.note}</span>` : ''}</div>
        </div>`).join('')}
    </div>
    ${ls.questsAbandoned > ls.questsCompleted ? '<div style="margin-top:6px;font-size:0.72rem;color:#f39c12">⚠ More quests abandoned than completed. No comment.</div>' : ''}
  `;
}

function closeModal(event) {
  if (!event || event.target === document.getElementById('modal')) {
    document.getElementById('modal').classList.add('hidden');
  }
}

// === Compare Mode ===
function toggleCompareMode() {
  compareMode = !compareMode;
  compareSelection = [null, null];
  document.getElementById('btn-compare-mode').classList.toggle('active', compareMode);
  document.getElementById('compare-bar').classList.toggle('hidden', !compareMode);
  updateCompareBanner();
  filterAndRender();
}

function cancelCompare() {
  compareMode = false;
  compareSelection = [null, null];
  document.getElementById('btn-compare-mode').classList.remove('active');
  document.getElementById('compare-bar').classList.add('hidden');
  filterAndRender();
}

function selectForCompare(name, realm) {
  if (compareSelection[0] === name) {
    compareSelection[0] = null;
  } else if (compareSelection[1] === name) {
    compareSelection[1] = null;
  } else if (!compareSelection[0]) {
    compareSelection[0] = name;
  } else if (!compareSelection[1]) {
    compareSelection[1] = name;
  } else {
    compareSelection[0] = compareSelection[1];
    compareSelection[1] = name;
  }
  updateCompareBanner();
  filterAndRender();
}

function updateCompareBanner() {
  document.getElementById('compare-char1').textContent = compareSelection[0] || '— Pick a character';
  document.getElementById('compare-char2').textContent = compareSelection[1] || '— Pick a character';
  const go = document.getElementById('btn-compare-go');
  go.disabled = !compareSelection[0] || !compareSelection[1];
}

async function doCompare() {
  if (!compareSelection[0] || !compareSelection[1]) return;

  const modal = document.getElementById('compare-modal');
  const body = document.getElementById('compare-body');
  modal.classList.remove('hidden');
  body.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text-dim)">Loading comparison...</div>';

  try {
    const m1 = allMembers.find(m => m.name === compareSelection[0]);
    const m2 = allMembers.find(m => m.name === compareSelection[1]);
    const realm1 = m1?.realm || 'onyxia';
    const realm2 = m2?.realm || 'onyxia';

    const char1 = m1;
    const char2 = m2;
    if (!char1 || !char2) {
      if (API_BASE) {
        const res = await fetch(`${API_BASE}/api/compare/${encodeURIComponent(realm1)}/${encodeURIComponent(compareSelection[0])}/${encodeURIComponent(realm2)}/${encodeURIComponent(compareSelection[1])}`);
        if (!res.ok) throw new Error(`${res.status}`);
        const data = await res.json();
        body.innerHTML = renderCompare(data.char1, data.char2);
        return;
      }
      throw new Error('character missing from snapshot');
    }
    body.innerHTML = renderCompare(char1, char2);
  } catch (err) {
    body.innerHTML = `<div style="text-align:center;padding:40px;color:#e74c3c">Compare failed: ${err.message}</div>`;
  }
}

function renderCompare(c1, c2) {
  if (!c1 || !c2) return '<div class="empty-state">One or both characters not found.</div>';

  const col1 = CLASS_COLORS[c1.className] || '#c8a84b';
  const col2 = CLASS_COLORS[c2.className] || '#c8a84b';
  const s1 = c1.stats || {};
  const s2 = c2.stats || {};

  function statRow(label, v1, v2, higherBetter = true, suffix = '') {
    const n1 = parseFloat(v1) || 0;
    const n2 = parseFloat(v2) || 0;
    const cls1 = n1 === n2 ? 'equal' : (n1 > n2) === higherBetter ? 'better' : 'worse';
    const cls2 = n1 === n2 ? 'equal' : (n2 > n1) === higherBetter ? 'better' : 'worse';
    return `
      <tr>
        <td style="text-align:right;padding:5px 8px" class="compare-val ${cls1}">${typeof v1 === 'number' ? v1.toLocaleString() : v1}${suffix}</td>
        <td style="text-align:center;padding:5px 4px;color:var(--text-dim);font-size:0.7rem;white-space:nowrap">${label}</td>
        <td style="text-align:left;padding:5px 8px" class="compare-val ${cls2}">${typeof v2 === 'number' ? v2.toLocaleString() : v2}${suffix}</td>
      </tr>`;
  }

  const gearComp = () => {
    const slots = [...new Set([...(c1.equipment||[]), ...(c2.equipment||[])].map(i => i.slot))];
    return slots.map(slot => {
      const i1 = c1.equipment?.find(i => i.slot === slot);
      const i2 = c2.equipment?.find(i => i.slot === slot);
      const v1 = i1?.ilvl || 0;
      const v2 = i2?.ilvl || 0;
      const c1cls = v1 === v2 ? 'equal' : v1 > v2 ? 'better' : 'worse';
      const c2cls = v1 === v2 ? 'equal' : v2 > v1 ? 'better' : 'worse';
      return `<tr>
        <td style="text-align:right;padding:4px 8px;font-size:0.78rem" class="${c1cls}">${i1 ? `${i1.name} (${v1})` : '—'}</td>
        <td style="text-align:center;padding:4px 4px;color:var(--text-dim);font-size:0.7rem">${slot}</td>
        <td style="text-align:left;padding:4px 8px;font-size:0.78rem" class="${c2cls}">${i2 ? `${i2.name} (${v2})` : '—'}</td>
      </tr>`;
    }).join('');
  };

  return `
    <div style="display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:10px;margin-bottom:20px;text-align:center">
      <div>
        <div style="font-size:1.5rem;font-weight:800;color:${col1}">${c1.name}</div>
        <div style="font-size:0.8rem;color:var(--text-dim)">${c1.className} · ${c1.spec} · L${c1.level}</div>
        <div style="font-size:2rem;font-weight:900;color:var(--gold)">${c1.averageIlvl}</div>
        <div style="font-size:0.65rem;color:var(--text-dim)">avg ilvl</div>
      </div>
      <div style="font-size:1.4rem;font-weight:800;color:var(--red-bright)">VS</div>
      <div>
        <div style="font-size:1.5rem;font-weight:800;color:${col2}">${c2.name}</div>
        <div style="font-size:0.8rem;color:var(--text-dim)">${c2.className} · ${c2.spec} · L${c2.level}</div>
        <div style="font-size:2rem;font-weight:900;color:var(--gold)">${c2.averageIlvl}</div>
        <div style="font-size:0.65rem;color:var(--text-dim)">avg ilvl</div>
      </div>
    </div>

    <div class="section-title">Stats Comparison</div>
    <table style="width:100%;border-collapse:collapse">
      ${statRow('Health', s1.health||0, s2.health||0)}
      ${statRow('Primary Stat', Math.max(s1.strength||0,s1.agility||0,s1.intellect||0), Math.max(s2.strength||0,s2.agility||0,s2.intellect||0))}
      ${statRow('Crit', s1.crit||0, s2.crit||0, true, '%')}
      ${statRow('Haste', s1.haste||0, s2.haste||0, true, '%')}
      ${statRow('Mastery', s1.mastery||0, s2.mastery||0, true, '%')}
      ${statRow('Versatility', s1.vers||0, s2.vers||0, true, '%')}
      ${statRow('Armor', s1.armor||0, s2.armor||0)}
    </table>

    <div class="section-title">Gear Comparison</div>
    <table style="width:100%;border-collapse:collapse">
      ${gearComp()}
    </table>
    <div style="margin-top:10px;font-size:0.7rem;color:var(--text-dim)">
      <span style="color:var(--green)">Green</span> = higher / better &nbsp;
      <span style="color:#e74c3c">Red</span> = lower / worse
    </div>
  `;
}

function closeCompareModal(event) {
  if (!event || event.target === document.getElementById('compare-modal')) {
    document.getElementById('compare-modal').classList.add('hidden');
  }
}

// === Mounts Tab ===
let mountsData = null;
let mountsFilter = 'all';

function buildMountsCharSelect() {
  return buildCollectionCharSelect('mounts', '🐎 Select a character above to view their mount collection');
}

async function loadMounts() {
  const sel = document.getElementById('mounts-char-select');
  const val = sel.value;
  if (!val) return;
  const [realm, name] = val.split('|');
  const grid = document.getElementById('mounts-grid');
  const summary = document.getElementById('mounts-summary');
  grid.innerHTML = '<div style="padding:40px;text-align:center;color:var(--text-dim)">Loading mount collection...</div>';
  summary.textContent = '';
  try {
    mountsData = await loadCollection('mounts', name, realm);
    renderMounts();
  } catch (err) {
    grid.innerHTML = `<div style="padding:40px;text-align:center;color:#e74c3c">Failed to load mounts: ${err.message}</div>`;
  }
}

let collectionsCache = null;
// Bumped whenever cached snapshot data is dropped, so dropdowns built from
// the old snapshot know to rebuild.
let snapshotGen = 0;

async function ensureCollections() {
  if (collectionsCache && collectionsCache.slug === currentGuildSlug) return;
  const slug = currentGuildSlug;
  try {
    const res = await fetch(`../data/collections-${slug}.json`, { cache: 'no-cache' });
    if (res.ok && slug === currentGuildSlug) collectionsCache = { slug, data: await res.json() };
  } catch (_) {}
}

function collectionRealm(member) {
  return member.realmSlug || (member.realm || 'onyxia').toLowerCase().replace(/'/g, '').replace(/\s+/g, '-');
}

function snapshotCollection(data, kind, name, realm) {
  const key = `${name}|${realm}`;
  // Earlier snapshots stored only the character name.
  return data?.[key]?.[kind] ?? data?.[name]?.[kind];
}

// The character pickers list only owned characters the snapshot actually has
// this collection for — a name in the list always loads — and are rebuilt
// for each guild and each new snapshot, never left holding the last guild's.
async function buildCollectionCharSelect(kind, placeholder) {
  const sel = document.getElementById(`${kind}-char-select`);
  const grid = document.getElementById(`${kind}-grid`);
  const summary = document.getElementById(`${kind}-summary`);
  // Capture what this build is for BEFORE awaiting: a guild switch or new
  // snapshot during the fetch must abandon this build, not stamp an empty
  // picker as built for the new guild.
  const builtFor = `${currentGuildSlug}:${snapshotGen}`;
  await ensureCollections();
  if (builtFor !== `${currentGuildSlug}:${snapshotGen}`) return;
  if (sel.dataset.builtFor === builtFor) {
    if (grid && !grid.innerHTML.trim()) grid.innerHTML = collectionPlaceholder(placeholder);
    return;
  }
  const previous = sel.value;
  const data = collectionsCache?.slug === currentGuildSlug ? collectionsCache.data : {};
  const members = allMembers
    .filter(m => m.owner && snapshotCollection(data, kind, m.name, collectionRealm(m)))
    .sort((a, b) => a.owner.localeCompare(b.owner) || (b.averageIlvl || 0) - (a.averageIlvl || 0));
  sel.replaceChildren(new Option(members.length ? 'Select a character...' : 'No collection data in this snapshot', ''));
  for (const m of members) {
    const realm = collectionRealm(m);
    const sameName = members.some(other => other !== m && other.name === m.name);
    const label = sameName ? `${m.name} (${m.realm || realm})` : m.name;
    const text = `[${m.owner}] ${label} — L${m.level} ${m.spec || ''} ${m.className}`;
    sel.appendChild(new Option(text, `${realm}|${m.name}`));
  }
  sel.dataset.builtFor = builtFor;
  if (previous && [...sel.options].some(o => o.value === previous)) {
    sel.value = previous;
  } else {
    // The previously shown character is not in this guild/snapshot.
    if (kind === 'pets') petsData = null; else mountsData = null;
    if (summary) summary.textContent = '';
    if (grid) grid.innerHTML = collectionPlaceholder(placeholder);
  }
}

function collectionPlaceholder(text) {
  return `<div class="empty-state" style="padding:60px;text-align:center;color:var(--text-dim)">${text}</div>`;
}

async function loadCollection(kind, name, realm) {
  await ensureCollections();
  const data = collectionsCache?.slug === currentGuildSlug ? collectionsCache.data : null;
  const fromSnapshot = snapshotCollection(data, kind, name, realm);
  if (fromSnapshot) return fromSnapshot;
  if (!API_BASE) throw new Error(`${kind} missing from snapshot`);
  const res = await fetch(`${API_BASE}/api/character/${encodeURIComponent(realm)}/${encodeURIComponent(name)}/${kind}`);
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}

function setMountsFilter(filter, btn) {
  mountsFilter = filter;
  document.querySelectorAll('#mounts-filter-pills .filter-pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderMounts();
}

function renderMounts() {
  if (!mountsData) return;
  const searchVal = (document.getElementById('mounts-search')?.value || '').toLowerCase();
  let mounts = mountsData.mounts || [];

  if (mountsFilter === 'fav') mounts = mounts.filter(m => m.isFavorite);
  if (mountsFilter === 'unusable') mounts = mounts.filter(m => !m.isUsable);
  if (searchVal) mounts = mounts.filter(m => m.name.toLowerCase().includes(searchVal));

  const favCount = mountsData.mounts.filter(m => m.isFavorite).length;
  document.getElementById('mounts-summary').textContent =
    `${mountsData.total} mounts collected · ${favCount} favorited · showing ${mounts.length}`;

  const grid = document.getElementById('mounts-grid');
  if (!mounts.length) {
    grid.innerHTML = '<div style="padding:40px;text-align:center;color:var(--text-dim)">No mounts match filters</div>';
    return;
  }

  grid.innerHTML = mounts.map(m => {
    const fav = m.isFavorite ? '<span class="pet-fav">⭐</span>' : '';
    const unusable = !m.isUsable ? '<span style="font-size:0.62rem;color:#e74c3c">🚫 Can\'t use</span>' : '';
    const color = m.isFavorite ? 'var(--gold)' : 'var(--text-bright)';
    return `
      <div class="pet-card" style="border-color:${m.isFavorite ? 'var(--gold)' : '#333'}33">
        <div class="pet-quality-bar" style="background:${m.isFavorite ? 'var(--gold)' : '#555'}"></div>
        <div class="pet-name" style="color:${color}">🐎 ${m.name}</div>
        <div class="pet-meta">${fav}${unusable}</div>
      </div>`;
  }).join('');
}

// === Pets Tab ===
let petsData = null;
let petsRarityFilter = '';
let petsFavOnly = false;

const QUALITY_COLORS = {
  Epic: '#a335ee', Rare: '#0070dd', Uncommon: '#1eff00', Common: '#ffffff', Poor: '#9d9d9d'
};

function buildPetsCharSelect() {
  return buildCollectionCharSelect('pets', '🐾 Select a character above to view their pet collection');
}

async function loadPets() {
  const sel = document.getElementById('pets-char-select');
  const val = sel.value;
  if (!val) return;
  const [realm, name] = val.split('|');
  const grid = document.getElementById('pets-grid');
  const summary = document.getElementById('pets-summary');
  grid.innerHTML = '<div style="padding:40px;text-align:center;color:var(--text-dim)">Loading pet collection...</div>';
  summary.textContent = '';
  try {
    petsData = await loadCollection('pets', name, realm);
    renderPets();
  } catch (err) {
    grid.innerHTML = `<div style="padding:40px;text-align:center;color:#e74c3c">Failed to load pets: ${err.message}</div>`;
  }
}

function setPetsRarity(rarity, btn) {
  petsRarityFilter = rarity;
  document.querySelectorAll('#pets-rarity-filter .filter-pill').forEach(b => {
    if (b.id !== 'pets-fav-btn') b.classList.remove('active');
  });
  btn.classList.add('active');
  renderPets();
}

function togglePetsFav(btn) {
  petsFavOnly = !petsFavOnly;
  btn.classList.toggle('active', petsFavOnly);
  renderPets();
}

function renderPets() {
  if (!petsData) return;
  const searchVal = (document.getElementById('pets-search')?.value || '').toLowerCase();
  let pets = petsData.pets || [];

  if (petsFavOnly) pets = pets.filter(p => p.isFavorite);
  if (petsRarityFilter) pets = pets.filter(p => p.quality === petsRarityFilter);
  if (searchVal) pets = pets.filter(p => p.name.toLowerCase().includes(searchVal));

  const byRarity = {};
  for (const p of petsData.pets) {
    byRarity[p.quality] = (byRarity[p.quality] || 0) + 1;
  }
  const rarityStr = Object.entries(byRarity)
    .sort((a,b) => ['Epic','Rare','Uncommon','Common','Poor'].indexOf(a[0]) - ['Epic','Rare','Uncommon','Common','Poor'].indexOf(b[0]))
    .map(([q,c]) => `<span style="color:${QUALITY_COLORS[q]||'#fff'}">${c} ${q}</span>`)
    .join(' · ');

  document.getElementById('pets-summary').innerHTML =
    `${petsData.total} total collected · ${petsData.unique} unique · ${rarityStr} · showing ${pets.length}`;

  const grid = document.getElementById('pets-grid');
  if (!pets.length) {
    grid.innerHTML = '<div style="padding:40px;text-align:center;color:var(--text-dim)">No pets match filters</div>';
    return;
  }

  grid.innerHTML = pets.map(p => {
    const color = QUALITY_COLORS[p.quality] || '#fff';
    const fav = p.isFavorite ? '<span class="pet-fav">⭐</span>' : '';
    const maxed = p.level >= 25 ? '<span class="pet-maxed">MAX</span>' : `<span class="pet-level">L${p.level}</span>`;
    return `
      <div class="pet-card" style="border-color:${color}22">
        <div class="pet-quality-bar" style="background:${color}"></div>
        <div class="pet-name" style="color:${color}">${p.name}</div>
        <div class="pet-meta">${fav}${maxed}<span class="pet-rarity" style="color:${color}">${p.quality}</span></div>
      </div>`;
  }).join('');
}

// ============================================================
// URL-based routing — shareable, bookmarkable dashboard state
// ============================================================
function updateURL() {
  const params = new URLSearchParams();
  if (currentGuildSlug !== 'deaths-edge') params.set('guild', currentGuildSlug);
  if (currentView !== 'roster') params.set('tab', currentView);
  if (sortBy !== 'ilvl') params.set('sort', sortBy);
  if (searchQuery) params.set('q', searchQuery);
  if (minLevel > 0) params.set('level', minLevel);
  if (filterOwners.size) params.set('owners', [...filterOwners].join(','));
  if (filterClasses.size) params.set('classes', [...filterClasses].join(','));
  if (filterRaces.size) params.set('races', [...filterRaces].join(','));
  if (lbOwnerFilter) params.set('lbowner', lbOwnerFilter);
  if (readinessOwnerFilter) params.set('readyowner', readinessOwnerFilter);
  if (readinessRiskFilter) params.set('readiness', readinessRiskFilter);
  const lbCat = document.getElementById('lb-category')?.value;
  if (lbCat && lbCat !== 'ilvl') params.set('lbcat', lbCat);
  const str = params.toString();
  history.replaceState(null, '', str ? `?${str}` : location.pathname);
}

function loadFromURL() {
  const params = new URLSearchParams(location.search);
  if (params.has('guild')) currentGuildSlug = params.get('guild');
  if (params.has('sort')) sortBy = params.get('sort');
  if (params.has('q')) searchQuery = params.get('q');
  if (params.has('level')) minLevel = parseInt(params.get('level')) || 0;
  if (params.has('owners')) params.get('owners').split(',').filter(Boolean).forEach(v => filterOwners.add(v));
  if (params.has('classes')) params.get('classes').split(',').filter(Boolean).forEach(v => filterClasses.add(v));
  if (params.has('races')) params.get('races').split(',').filter(Boolean).forEach(v => filterRaces.add(v));
  if (params.has('lbowner')) lbOwnerFilter = params.get('lbowner');
  if (params.has('readyowner')) readinessOwnerFilter = params.get('readyowner');
  if (params.has('readiness')) readinessRiskFilter = params.get('readiness');
  // tab is applied after guild data loads (see applyURLTab)
}

function applyURLTab() {
  const params = new URLSearchParams(location.search);
  const tab = params.get('tab');
  const lbCat = params.get('lbcat');
  if (lbCat) {
    const el = document.getElementById('lb-category');
    if (el) el.value = lbCat;
  }
  if (tab && tab !== 'roster') switchView(tab);
}

// ============================================================
// Raid Progress Tab
// ============================================================
let raidData = null;
let raidLoaded = false;
let raidDiff = 'normal';
let raidTierIdx = 0;
let raidOwnerFilter = '';

async function initRaids() {
  if (raidLoaded) { renderRaids(); return; }
  document.getElementById('raid-loading').style.display = 'block';
  document.getElementById('raid-content').innerHTML = '';
  try {
    raidData = await fetchData(
      `raid-${currentGuildSlug}.json`,
      `/api/guild/raid-progress?slug=${currentGuildSlug}`,
    );
    raidLoaded = true;
    buildRaidTierPills();
    buildRaidOwnerPills();
    document.getElementById('raid-loading').style.display = 'none';
    renderRaids();
  } catch (err) {
    document.getElementById('raid-loading').innerHTML =
      `<div style="color:#e74c3c">⚠️ Failed to load raid data: ${err.message}</div>`;
  }
}

function buildRaidTierPills() {
  const el = document.getElementById('raid-tier-pills');
  if (!el || !raidData?.tiers?.length) return;
  el.innerHTML = raidData.tiers.map((t, i) =>
    `<button class="filter-pill${i === raidTierIdx ? ' active' : ''}" onclick="setRaidTier(${i},this)">${t.season}: ${t.short}</button>`
  ).join('');
}

function buildRaidOwnerPills() {
  const el = document.getElementById('raid-owner-pills');
  if (!el) return;
  const pills = [['', 'All'], ...OWNERS.map(o => [o, o])];
  el.innerHTML = pills.map(([val, label]) => {
    const col = val ? `style="--pill-color:${OWNER_COLORS[val]}"` : '';
    const active = raidOwnerFilter === val ? 'active' : '';
    return `<button class="filter-pill ${active}" ${col} onclick="setRaidOwner('${val}',this)">${label}</button>`;
  }).join('');
}

function setRaidTier(idx, btn) {
  raidTierIdx = idx;
  document.querySelectorAll('#raid-tier-pills .filter-pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderRaids();
}

function setRaidDiff(diff, btn) {
  raidDiff = diff;
  document.querySelectorAll('#raid-diff-pills .filter-pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderRaids();
}

function setRaidOwner(val, btn) {
  raidOwnerFilter = val;
  document.querySelectorAll('#raid-owner-pills .filter-pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderRaids();
}

function renderRaids() {
  if (!raidData) return;
  const el = document.getElementById('raid-content');
  const tierDef = raidData.tiers?.[raidTierIdx];
  if (!tierDef) {
    el.innerHTML = '<div class="empty-state" style="padding:60px;text-align:center">No raid tiers available</div>';
    return;
  }

  // Unknown is never zero — but an empty `tiers` IS a real zero: the pipeline
  // omits a member whose raid fetch failed (with nothing to carry forward),
  // so a member present with no tiers was fetched and has no kills. Only a
  // file with no member records at all means the progress is unknown.
  if (!(raidData.members || []).length) {
    el.innerHTML = '<div class="empty-state" style="padding:60px;text-align:center;color:var(--text-dim)">' +
      'Raid progress is not in this snapshot. It will appear after the next successful data refresh.</div>';
    return;
  }

  const bossList = tierDef.bosses || [];
  const bossCount = bossList.length;

  // Filter + sort members. Restrict to the OWNER_MAP crew so raid view stays
  // consistent with the rest of the dashboard.
  let members = (raidData.members || []).filter(m => {
    if (!getOwner(m.name)) return false;
    if (raidOwnerFilter && getOwner(m.name) !== raidOwnerFilter) return false;
    return true;
  });
  // Sort by kills desc in selected diff/tier
  members = members.sort((a, b) => {
    const ta = a.tiers?.find(t => t.id === tierDef.id);
    const tb = b.tiers?.find(t => t.id === tierDef.id);
    const ka = ta ? ta.bosses.filter(boss => (boss.kills[raidDiff] || 0) > 0).length : 0;
    const kb = tb ? tb.bosses.filter(boss => (boss.kills[raidDiff] || 0) > 0).length : 0;
    if (kb !== ka) return kb - ka;
    return a.name.localeCompare(b.name);
  });

  // Summary bar
  const totalKills = members.filter(m => {
    const t = m.tiers?.find(t => t.id === tierDef.id);
    return t && t.bosses.some(b => (b.kills[raidDiff] || 0) > 0);
  }).length;

  const diffLabel = raidDiff.charAt(0).toUpperCase() + raidDiff.slice(1);

  // Boss header row
  const bossHeaders = bossList.map(b =>
    `<div class="raid-boss-header" title="${b.name}">${b.short || b.name.split(' ')[0]}</div>`
  ).join('');

  // Member rows
  const rows = members.map(m => {
    const owner = getOwner(m.name);
    const ownerColor = owner ? OWNER_COLORS[owner] : 'var(--text-dim)';
    const tier = m.tiers?.find(t => t.id === tierDef.id);
    const kills = tier ? tier.bosses : bossList.map(b => ({ ...b, kills: {} }));
    const killCount = kills.filter(b => (b.kills[raidDiff] || 0) > 0).length;
    const pct = Math.round((killCount / bossCount) * 100);

    const bossCells = bossList.map(bossDef => {
      const bossKill = kills.find(b => b.id === bossDef.id);
      const count = bossKill ? (bossKill.kills[raidDiff] || 0) : 0;
      if (count > 0) {
        return `<div class="raid-cell raid-kill" title="${bossDef.name}: ${count} kill${count>1?'s':''}">${count > 1 ? count : '✓'}</div>`;
      }
      return `<div class="raid-cell raid-miss" title="${bossDef.name}: not killed">—</div>`;
    }).join('');

    return `
      <div class="raid-row">
        <div class="raid-char-name" onclick="openDetail(${jsArg(m.name)}, ${jsArg(m.realm || 'onyxia')})" style="cursor:pointer" title="View character">
          <span style="color:${ownerColor};font-size:0.7rem;margin-right:4px">${owner ? `[${owner}]` : ''}</span>
          ${m.name}
          <span class="raid-progress-text">${killCount}/${bossCount}</span>
        </div>
        <div class="raid-progress-bar-wrap">
          <div class="raid-progress-bar" style="width:${pct}%;background:${pct===100?'var(--gold)':pct>50?'#27ae60':'#2980b9'}"></div>
        </div>
        <div class="raid-boss-cells">${bossCells}</div>
      </div>`;
  }).join('');

  const noData = members.every(m => !m.tiers?.find(t => t.id === tierDef.id));

  el.innerHTML = `
    <div class="raid-header-bar">
      <div style="font-size:1rem;font-weight:700;color:var(--gold)">${tierDef.name}</div>
      <div style="font-size:0.75rem;color:var(--text-dim)">${diffLabel} — ${totalKills} of ${members.length} members have started</div>
    </div>
    ${noData ? `<div class="empty-state" style="padding:60px;text-align:center">
      <div style="font-size:2rem;margin-bottom:12px">⚔️</div>
      <div style="color:var(--text-dim)">No guild members have entered <strong style="color:var(--text-bright)">${tierDef.name}</strong> on ${diffLabel} yet.</div>
      <div style="font-size:0.75rem;color:var(--text-dim);margin-top:8px">Data updates as members complete encounters.</div>
    </div>` : `
    <div class="raid-table">
      <div class="raid-table-header">
        <div class="raid-char-name-header">Character</div>
        <div class="raid-progress-header">Progress</div>
        <div class="raid-boss-cells-header">${bossHeaders}</div>
      </div>
      ${rows}
    </div>`}
  `;
}
