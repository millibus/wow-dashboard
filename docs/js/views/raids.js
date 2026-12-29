import { el, clear } from '../dom.js';
import { DIFFICULTIES } from '../config.js';
import { classDot, plural } from './parts.js';
import { identityKey } from '../api.js';

const collator = new Intl.Collator();

function tiersOf(catalog) {
  return Array.isArray(catalog?.tiers) ? catalog.tiers : [];
}

function killsByBoss(memberRaid, tierId) {
  const tiers = memberRaid?.tiers || [];
  let tier = null;
  for (let i = 0; i < tiers.length; i += 1) {
    if (tiers[i].id === tierId) { tier = tiers[i]; break; }
  }
  const map = new Map();
  const bosses = tier?.bosses || [];
  for (let i = 0; i < bosses.length; i += 1) map.set(bosses[i].id, bosses[i].kills || {});
  return map;
}

export function renderRaidFilters(container, state, actions) {
  clear(container);
  const tiers = tiersOf(state.catalog);
  if (!tiers.length) return;

  const tierRow = el('div', { class: 'filter-group', role: 'group', 'aria-label': 'Raid' },
    el('span', { class: 'filter-group-label', 'aria-hidden': 'true', text: 'Raid' }));
  const pills = el('div', { class: 'filter-pills' });
  for (const tier of tiers) {
    pills.appendChild(el('button', {
      class: 'pill', type: 'button',
      'aria-pressed': String(state.tierId === tier.id),
      dataset: { fk: `tier:${tier.id}` },
      text: tier.season ? `${tier.name} · ${tier.season}` : tier.name,
      onclick: () => actions.setTier(tier.id),
    }));
  }
  tierRow.appendChild(pills);

  const seg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Raid difficulty' });
  for (const d of DIFFICULTIES) {
    seg.appendChild(el('button', {
      type: 'button', 'aria-pressed': String(state.difficulty === d.key),
      dataset: { fk: `diff:${d.key}` },
      text: d.label, onclick: () => actions.setDifficulty(d.key),
    }));
  }
  const frag = document.createDocumentFragment();
  frag.appendChild(tierRow);
  frag.appendChild(el('div', { class: 'filter-group' },
    el('span', { class: 'filter-group-label', 'aria-hidden': 'true', text: 'Difficulty' }), seg));
  container.appendChild(frag);
}

export function renderRaids(container, state, onOpen) {
  clear(container);
  const tiers = tiersOf(state.catalog);

  if (state.raids === null && state.catalog === undefined) {
    container.appendChild(el('div', { class: 'empty-state' }, el('p', { class: 'empty-title', text: 'Loading raids…' })));
    return;
  }
  if (!state.raids || !tiers.length) {
    container.appendChild(el('div', { class: 'empty-state' },
      el('p', { class: 'empty-title', text: state.catalog === null
        ? 'The raid catalog is unavailable in this snapshot.'
        : 'No raid data in this snapshot yet.' }),
      el('p', { class: 'empty-hint', text: 'Boss progress will show here once the next refresh brings it in.' })));
    return;
  }

  const tier = tiers.find(t => t.id === state.tierId) || tiers[0];
  const bosses = tier.bosses || [];
  const rosterMembers = state.roster?.members || [];
  const rosterById = new Map();
  for (let i = 0; i < rosterMembers.length; i += 1) rosterById.set(rosterMembers[i].id, rosterMembers[i]);

  const raidMembers = state.raids.members || [];
  const raiders = [];
  for (let i = 0; i < raidMembers.length; i += 1) {
    const r = raidMembers[i];
    const member = rosterById.get(r.id);
    if (member) raiders.push({ raid: r, member, kills: killsByBoss(r, tier.id) });
  }

  const cleared = {};
  let anyKill = false;
  for (const d of DIFFICULTIES) {
    let count = 0;
    for (let b = 0; b < bosses.length; b += 1) {
      const bossId = bosses[b].id;
      for (let i = 0; i < raiders.length; i += 1) {
        if ((raiders[i].kills.get(bossId)?.[d.key] || 0) > 0) { count += 1; break; }
      }
    }
    cleared[d.key] = count;
    if (count > 0) anyKill = true;
  }

  const frag = document.createDocumentFragment();
  frag.appendChild(renderTierHeader(tier, bosses, raiders, cleared, state.catalog?.expansionName));

  if (!bosses.length) {
    frag.appendChild(el('div', { class: 'empty-state' },
      el('p', { class: 'empty-title', text: `No encounters are listed for ${tier.name}.` }),
      el('p', { class: 'empty-hint', text: 'The discovered catalog has this raid but not its bosses yet.' })));
    container.appendChild(frag);
    return;
  }
  if (!raiders.length) {
    frag.appendChild(el('div', { class: 'empty-state' },
      el('p', { class: 'empty-title', text: 'No characters have raid records in this snapshot.' })));
    container.appendChild(frag);
    return;
  }

  if (!anyKill) {
    frag.appendChild(renderUnopened(tier, bosses, raiders));
    container.appendChild(frag);
    return;
  }

  const diff = state.difficulty;
  const wrap = el('div', { class: 'matrix-wrap', tabindex: '0', role: 'region', 'aria-label': `${tier.name} boss kills, ${diff}` });
  const table = el('table', { class: 'matrix' });
  const headRow = el('tr', {}, el('th', { scope: 'col', class: 'matrix-corner', text: 'Raider' }));
  for (const boss of bosses) {
    headRow.appendChild(el('th', { scope: 'col', class: 'matrix-boss', title: boss.name },
      el('span', { text: boss.short || boss.name })));
  }
  table.appendChild(el('thead', {}, headRow));

  const tbody = document.createElement('tbody');
  const bodyFrag = document.createDocumentFragment();
  for (let i = 0; i < raiders.length; i += 1) {
    const { raid, member, kills } = raiders[i];
    const row = document.createElement('tr');
    const nameCell = document.createElement('th');
    nameCell.setAttribute('scope', 'row');
    nameCell.className = 'matrix-name';
    if (member.className) nameCell.appendChild(classDot(member.className));
    const btn = document.createElement('button');
    btn.className = 'linklike';
    btn.type = 'button';
    btn.setAttribute('data-fk', `raid:${identityKey(member)}`);
    btn.setAttribute('data-idx', String(i));
    btn.textContent = member.name;
    nameCell.appendChild(btn);
    if (raid.status === 'carried_forward') {
      nameCell.appendChild(el('span', { class: 'note', text: 'older data' }));
    }
    row.appendChild(nameCell);
    for (let b = 0; b < bosses.length; b += 1) {
      const boss = bosses[b];
      const count = kills.get(boss.id)?.[diff];
      const killed = typeof count === 'number' && count > 0;
      const td = document.createElement('td');
      td.className = killed ? 'matrix-cell is-killed' : 'matrix-cell';
      td.title = `${member.name} — ${boss.name} (${diff}): ${killed ? `${count} kill${count > 1 ? 's' : ''}` : 'no kills recorded'}`;
      const span = document.createElement('span');
      span.textContent = killed ? String(count) : '—';
      td.appendChild(span);
      row.appendChild(td);
    }
    bodyFrag.appendChild(row);
  }
  tbody.addEventListener('click', e => {
    const btn = e.target instanceof Element ? e.target.closest('button.linklike') : null;
    if (!btn) return;
    const entry = raiders[Number(btn.dataset.idx)];
    if (entry) onOpen(entry.member);
  });
  tbody.appendChild(bodyFrag);
  table.appendChild(tbody);
  wrap.appendChild(table);
  frag.appendChild(wrap);
  frag.appendChild(el('p', { class: 'note', text: 'Kills are counted per character. A dash means no kill on record, which is not the same as zero attempts. Select a name to open their sheet.' }));
  container.appendChild(frag);
}

function renderTierHeader(tier, bosses, raiders, cleared, expansionName) {
  const head = el('div', { class: 'tier-head' });
  head.appendChild(el('div', { class: 'tier-title' },
    el('p', { class: 'eyebrow', text: [expansionName, tier.season].filter(Boolean).join(' · ') || 'Raid' }),
    el('h3', { text: tier.name }),
    el('p', { class: 'tier-sub', text: [
      plural(bosses.length, 'encounter', 'encounters'),
      `${plural(raiders.length, 'character', 'characters')} tracked`,
    ].join(' · ') }),
  ));

  const meters = el('div', { class: 'tier-meters' });
  for (const d of DIFFICULTIES) {
    const n = cleared[d.key];
    const pct = bosses.length ? Math.round((n / bosses.length) * 100) : 0;
    meters.appendChild(el('div', { class: n ? 'tier-meter is-started' : 'tier-meter' },
      el('span', { class: 'tier-meter-value' },
        el('b', { text: String(n) }),
        el('span', { text: `/${bosses.length}` }),
      ),
      el('span', { class: 'tier-meter-label', text: d.label }),
      el('span', {
        class: 'meter', role: 'img',
        'aria-label': `${d.label}: ${n} of ${bosses.length} bosses down`,
      }, el('span', { class: 'meter-fill', style: { width: `${pct}%` } })),
    ));
  }
  head.appendChild(meters);
  return head;
}

function renderUnopened(tier, bosses, raiders) {
  const box = el('div', { class: 'unopened' });
  box.appendChild(
    el('div', { class: 'unopened-lede' },
      el('div', { class: 'portal', 'aria-hidden': 'true' }, el('span', {})),
      el('div', {},
        el('p', { class: 'unopened-title', text: 'Nobody has a kill in here yet.' }),
        el('p', { class: 'unopened-hint', text:
          `${tier.name} is untouched on every difficulty. The first boss to fall will be marked here after the next hourly refresh.` }),
      ),
    ),
  );
  const list = el('ol', { class: 'boss-list' });
  bosses.forEach((boss, i) => {
    list.appendChild(el('li', { class: 'boss' },
      el('span', { class: 'boss-n', 'aria-hidden': 'true', text: String(i + 1).padStart(2, '0') }),
      el('span', { class: 'boss-name', text: boss.name }),
      el('span', { class: 'boss-pips', role: 'img', 'aria-label': 'No kills on Normal, Heroic or Mythic' },
        ...DIFFICULTIES.map(d => el('span', { class: 'pip', text: d.short }))),
    ));
  });
  box.appendChild(list);
  box.appendChild(el('p', { class: 'note', text:
    `Tracked for raids: ${raiders.map(r => r.member.name).sort(collator.compare).join(', ')}.` }));
  return box;
}
