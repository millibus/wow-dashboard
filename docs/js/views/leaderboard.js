import { el, clear, safeUrl } from '../dom.js';
import { classColor, levelCap } from '../config.js';
import { describe, isAtCap, plural, listNames } from './parts.js';
import { identityKey } from '../api.js';

const collator = new Intl.Collator();
const numFmt = new Intl.NumberFormat('en-US');
const rowsCache = new WeakMap();
const mountedTables = new WeakMap();
let rowTemplate = null;

export const CATEGORIES = [
  { key: 'ilvl', label: 'Item level', needs: 'equipment', capOnly: true, of: m => m.ilvl,
    blurb: cap => `Average equipped item level, among characters at level ${cap}.` },
  { key: 'achievements', label: 'Achievement points', needs: 'profile', of: m => m.achievementPoints,
    blurb: () => 'Achievement points. They are shared across an account, so one player’s characters tie.' },
  { key: 'quests', label: 'Quests', needs: 'achievements', of: m => m.lifeStats?.questsCompleted,
    blurb: () => 'Quests completed, all time.' },
  { key: 'bosses', label: 'Boss kills', needs: 'achievements', of: m => m.lifeStats?.bossesDefeated,
    blurb: () => 'Dungeon and raid bosses defeated, all time.' },
  { key: 'content', label: 'Content run', needs: 'achievements',
    of: m => sum(m.lifeStats, ['dungeonsEntered', 'raidsEntered', 'delvesCompleted']),
    blurb: () => 'Dungeons and raids entered plus delves completed, all time.' },
  { key: 'deaths', label: 'Deaths', needs: 'achievements', of: m => m.lifeStats?.totalDeaths,
    blurb: () => 'Total deaths, all time. Most deaths first; make of that what you will.' },
];

function sum(obj, keys) {
  if (!obj) return null;
  let total = null;
  for (const k of keys) {
    if (typeof obj[k] === 'number') total = (total || 0) + obj[k];
  }
  return total;
}

function valueOf(member, category) {
  if (member.components?.[category.needs] === 'unavailable') return null;
  const v = category.of(member);
  return typeof v === 'number' ? v : null;
}

function getRankedData(roster, manifest, category) {
  let byCategory = roster ? rowsCache.get(roster) : null;
  if (!byCategory || byCategory.manifest !== manifest || byCategory.len !== (roster?.members?.length || 0)) {
    byCategory = { manifest, len: roster?.members?.length || 0, map: new Map() };
    if (roster) rowsCache.set(roster, byCategory);
  }
  const existing = byCategory.map.get(category.key);
  if (existing) return existing;

  const cap = levelCap(manifest);
  const members = roster?.members || [];
  const capOnly = !!category.capOnly && cap !== null;
  const eligible = capOnly ? members.filter(m => isAtCap(m, manifest)) : members;
  const rows = [];
  for (let i = 0; i < eligible.length; i += 1) {
    const m = eligible[i];
    const value = valueOf(m, category);
    if (value !== null) rows.push({ member: m, value });
  }
  rows.sort((a, b) => b.value - a.value || collator.compare(a.member.name, b.member.name));
  const result = { cap, capOnly, eligible, rows };
  byCategory.map.set(category.key, result);
  return result;
}

function getRowTemplate() {
  if (rowTemplate) return rowTemplate;
  const tr = document.createElement('tr');
  const tdRank = document.createElement('td');
  tdRank.className = 'lb-rank';

  const tdWho = document.createElement('td');
  const who = document.createElement('div');
  who.className = 'lb-who';
  const arch = document.createElement('span');
  arch.className = 'arch';
  arch.setAttribute('aria-hidden', 'true');
  const img = document.createElement('img');
  img.alt = '';
  img.width = 40;
  img.height = 40;
  img.loading = 'lazy';
  img.decoding = 'async';
  arch.appendChild(img);
  const id = document.createElement('span');
  id.className = 'lb-id';
  const nameBtn = document.createElement('button');
  nameBtn.className = 'linklike lb-name';
  nameBtn.type = 'button';
  const sub = document.createElement('span');
  sub.className = 'lb-sub';
  const dot = document.createElement('span');
  dot.className = 'class-dot';
  dot.setAttribute('aria-hidden', 'true');
  const subText = document.createElement('span');
  sub.appendChild(dot);
  sub.appendChild(subText);
  id.appendChild(nameBtn);
  id.appendChild(sub);
  who.appendChild(arch);
  who.appendChild(id);
  tdWho.appendChild(who);

  const tdVal = document.createElement('td');
  tdVal.className = 'lb-value';
  const numSpan = document.createElement('span');
  numSpan.className = 'num';
  const bar = document.createElement('span');
  bar.className = 'lb-bar';
  bar.setAttribute('aria-hidden', 'true');
  const barFill = document.createElement('span');
  bar.appendChild(barFill);
  tdVal.appendChild(numSpan);
  tdVal.appendChild(bar);

  tr.appendChild(tdRank);
  tr.appendChild(tdWho);
  tr.appendChild(tdVal);
  rowTemplate = tr;
  return tr;
}

export function renderLeaderboardFilters(container, state, actions) {
  clear(container);
  if (!state.roster) return;
  const row = el('div', { class: 'filter-pills', role: 'group', 'aria-label': 'Metric' });
  for (const c of CATEGORIES) {
    row.appendChild(el('button', {
      class: 'pill', type: 'button',
      'aria-pressed': String(state.category === c.key),
      dataset: { fk: `metric:${c.key}` },
      text: c.label,
      onclick: () => actions.setCategory(c.key),
    }));
  }
  container.appendChild(row);
}

export function renderLeaderboard(container, state, onOpen, actions) {
  clear(container);
  const category = CATEGORIES.find(c => c.key === state.category) || CATEGORIES[0];
  const members = state.roster?.members || [];
  const { cap, capOnly, eligible, rows } = getRankedData(state.roster, state.manifest, category);
  const unknown = eligible.length - rows.length;

  const frag = document.createDocumentFragment();
  frag.appendChild(el('p', { class: 'view-blurb', text: category.blurb(cap) }));

  if (!members.length) {
    frag.appendChild(el('div', { class: 'empty-state' },
      el('p', { class: 'empty-title', text: 'No characters to rank.' })));
    container.appendChild(frag);
    return;
  }

  if (!rows.length) {
    const box = el('div', { class: 'empty-state' });
    if (capOnly && eligible.length) {
      const n = eligible.length;
      box.append(
        el('p', { class: 'empty-title', text: 'Item levels are unknown right now.' }),
        el('p', { class: 'empty-hint', text:
          `${n === 1 ? 'One character is' : `${n} characters are`} at level ${cap}, but the armory reported no gear ` +
          `for ${n === 1 ? 'it' : 'them'} in this snapshot. Unknown, not zero.` }),
        el('button', {
          class: 'btn', type: 'button', text: 'See achievement points instead',
          dataset: { fk: 'lb-alt' }, onclick: () => actions.setCategory('achievements'),
        }),
      );
    } else if (capOnly) {
      let top = 0;
      for (let i = 0; i < members.length; i += 1) {
        const lvl = members[i].level || 0;
        if (lvl > top) top = lvl;
      }
      const leaders = members.filter(m => (m.level || 0) === top).map(m => m.name);
      box.append(
        el('p', { class: 'empty-title', text: `Nobody is level ${cap} yet.` }),
        el('p', { class: 'empty-hint', text:
          `Item level only means something at the cap, so there is no ladder to show. ` +
          `Closest so far: ${listNames(leaders.slice(0, 4))}${leaders.length > 4 ? ' and others' : ''} at level ${top}.` }),
        el('button', {
          class: 'btn', type: 'button', text: 'See achievement points instead',
          dataset: { fk: 'lb-alt' }, onclick: () => actions.setCategory('achievements'),
        }),
      );
    } else {
      box.append(
        el('p', { class: 'empty-title', text: `No ${category.label.toLowerCase()} on record.` }),
        el('p', { class: 'empty-hint', text: 'The armory reported nothing for this in the current snapshot.' }),
      );
    }
    frag.appendChild(box);
    container.appendChild(frag);
    return;
  }

  let containerCache = mountedTables.get(container);
  if (!containerCache || containerCache.roster !== state.roster || containerCache.manifest !== state.manifest) {
    containerCache = { roster: state.roster, manifest: state.manifest, onOpen, byCat: new Map() };
    mountedTables.set(container, containerCache);
  } else {
    containerCache.onOpen = onOpen;
  }

  const cachedWrap = containerCache.byCat.get(category.key);
  if (cachedWrap) {
    frag.appendChild(cachedWrap);
  } else {
    const top = rows[0].value || 1;
    const wrap = el('div', { class: 'lb-wrap' });
    const table = el('table', { class: 'lb-table' },
      el('caption', { class: 'visually-hidden', text: `Characters ranked by ${category.label.toLowerCase()}` }),
      el('thead', {}, el('tr', {},
        el('th', { scope: 'col', class: 'lb-rank-hd', text: 'Rank' }),
        el('th', { scope: 'col', text: 'Character' }),
        el('th', { scope: 'col', class: 'num', text: category.label }),
      )),
    );

    const tbody = document.createElement('tbody');
    const memberByIndex = new Array(rows.length);
    const bodyFrag = document.createDocumentFragment();
    const tmpl = getRowTemplate();
    let rank = 0;
    let lastValue = Symbol('none');

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row.value !== lastValue) rank = i + 1;
      lastValue = row.value;
      const m = row.member;
      memberByIndex[i] = m;
      const key = identityKey(m);
      const desc = describe(m);
      const sub = desc ? (capOnly ? desc : `${desc} · level ${m.level}`) : (capOnly ? '' : `level ${m.level}`);
      const color = classColor(m.className);
      const initial = (m.name || '?')[0];

      const tr = tmpl.cloneNode(true);
      if (rank <= 3) tr.className = `is-top is-rank-${rank}`;
      tr.firstChild.textContent = String(rank);

      const who = tr.childNodes[1].firstChild;
      const arch = who.firstChild;
      arch.style.setProperty('--class-color', color);
      arch._initial = initial;
      const avatarHref = m.avatarUrl ? safeUrl(m.avatarUrl) : null;
      if (avatarHref) {
        arch.firstChild.setAttribute('src', avatarHref);
      } else {
        arch.className = 'arch is-empty';
        arch.textContent = initial;
      }

      const id = who.lastChild;
      const btn = id.firstChild;
      btn.setAttribute('data-fk', `lb:${key}`);
      btn.setAttribute('data-idx', String(i));
      btn.textContent = m.name;

      const subEl = id.lastChild;
      if (m.className) {
        subEl.firstChild.style.setProperty('--class-color', color);
        subEl.lastChild.textContent = sub;
      } else {
        subEl.removeChild(subEl.firstChild);
        subEl.firstChild.textContent = sub;
      }

      const valCell = tr.lastChild;
      valCell.firstChild.textContent = numFmt.format(row.value);
      valCell.lastChild.firstChild.style.width = `${Math.max(2, Math.round((row.value / top) * 100))}%`;
      bodyFrag.appendChild(tr);
    }

    tbody.addEventListener('click', e => {
      const btn = e.target instanceof Element ? e.target.closest('button.lb-name') : null;
      if (!btn) return;
      const m = memberByIndex[Number(btn.dataset.idx)];
      if (m) containerCache.onOpen(m);
    });

    tbody.addEventListener('error', e => {
      const target = e.target;
      if (!(target instanceof HTMLImageElement)) return;
      const arch = target.parentElement;
      if (!arch || !arch.classList.contains('arch')) return;
      arch.textContent = arch._initial || '?';
      arch.classList.add('is-empty');
    }, true);

    tbody.appendChild(bodyFrag);
    table.appendChild(tbody);
    wrap.appendChild(table);
    containerCache.byCat.set(category.key, wrap);
    frag.appendChild(wrap);
  }

  if (capOnly && members.length > eligible.length) {
    frag.appendChild(el('p', {
      class: 'note',
      text: `${plural(members.length - eligible.length, 'character is', 'characters are')} below level ${cap} and not ranked: item level does not compare across levels.`,
    }));
  }
  if (unknown) {
    frag.appendChild(el('p', {
      class: 'note',
      text: `${plural(unknown, 'character has', 'characters have')} no value for this in the snapshot. Unknown is not listed as zero.`,
    }));
  }
  container.appendChild(frag);
}
