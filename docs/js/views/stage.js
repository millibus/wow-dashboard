import { el, clear } from '../dom.js';
import { identityKey } from '../api.js';
import { STAGE, classColor } from '../config.js';
import { mainRawUrl, describe, isAtCap, ilvlText } from './parts.js';
import { levelOrder } from './roster.js';

const failed = new Set();
const loaded = new Set();
const candidateCache = new WeakMap();
let lastSignature = null;
let observed = false;
let pending = 0;
let posterMeasureKey = null;
let posterNaturalWidth = 0;
let lastPosterAppliedKey = null;

function tierFor(width) {
  return STAGE.tiers.find(t => width >= t.minWidth) || STAGE.tiers[STAGE.tiers.length - 1];
}

function centreOut(n) {
  const mid = (n - 1) / 2;
  return [...Array(n).keys()].sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid) || a - b);
}

function jitter(id, span) {
  return ((Number(id) || 0) % (span * 2 + 1)) - span;
}

export function stageMode(state) {
  if (state.game === 'forever') return 'forever';
  return state.tab === 'roster' ? 'full' : 'slim';
}

export function fitPoster(stage, title, dims = null) {
  if (!stage.classList.contains('is-full')) {
    if (title.style.fontSize) title.style.fontSize = '';
    lastPosterAppliedKey = null;
    return;
  }
  const W = dims ? dims.W : stage.clientWidth;
  const H = dims ? dims.H : stage.clientHeight;
  const wordCount = title.children.length;
  if (!W || !wordCount) return;

  const fontState = document.fonts ? document.fonts.status : '';
  const text = title.dataset.text || '';
  const measureKey = `${text}\0${wordCount}\0${fontState}`;
  const appliedKey = `${measureKey}\0${W}\0${H}`;
  if (appliedKey === lastPosterAppliedKey && title.style.fontSize) return;

  if (measureKey !== posterMeasureKey) {
    title.style.fontSize = '100px';
    let sum = 0;
    for (let i = 0; i < wordCount; i += 1) sum += title.children[i].getBoundingClientRect().width;
    posterNaturalWidth = sum + 24 * (wordCount - 1);
    posterMeasureKey = measureKey;
  }
  if (!posterNaturalWidth) return;
  const narrow = W < 700;
  const target = narrow ? W * 0.94 : Math.min(W * 0.9, 1320);
  const maxByHeight = H * (narrow ? 0.4 : 0.6);
  title.style.fontSize = `${Math.min(maxByHeight, 100 * target / posterNaturalWidth).toFixed(1)}px`;
  lastPosterAppliedKey = appliedKey;
}

function sortedCandidates(roster, manifest) {
  if (!roster) return [];
  const members = roster.members || [];
  const cached = candidateCache.get(roster);
  if (cached && cached.manifest === manifest && cached.len === members.length) return cached.list;
  const byLevel = levelOrder(manifest);
  const list = [];
  for (let i = 0; i < members.length; i += 1) {
    const m = members[i];
    if (m.components?.media === 'unavailable') continue;
    const url = mainRawUrl(m);
    if (url) list.push({ member: m, url });
  }
  list.sort((a, b) => byLevel(a.member, b.member));
  candidateCache.set(roster, { manifest, len: members.length, list });
  return list;
}

function pick(state, total) {
  const all = sortedCandidates(state.roster, state.manifest);
  if (!all.length) return [];
  const out = [];
  for (let i = 0; i < all.length && out.length < total; i += 1) {
    if (!failed.has(all[i].url)) out.push(all[i]);
  }
  return out;
}

function figure(candidate, row, x, groundY, scale, z, state, onOpen, rerender) {
  const { member, url } = candidate;
  const { hit, foot, source } = STAGE;
  const key = identityKey(member);
  const what = describe(member);
  const btn = el('button', {
    class: `fig fig-r${row}${loaded.has(url) ? ' is-loaded' : ''}`, type: 'button',
    'aria-label': [member.name, `level ${member.level}`, what].filter(Boolean).join(', '),
    dataset: { key, fk: `fig:${key}` },
    style: {
      left: `${(x + (hit.x0 - foot.x) * scale).toFixed(1)}px`,
      top: `${(groundY + (hit.y0 - foot.y) * scale).toFixed(1)}px`,
      width: `${((hit.x1 - hit.x0) * scale).toFixed(1)}px`,
      height: `${((hit.y1 - hit.y0) * scale).toFixed(1)}px`,
      'z-index': String(z),
      '--class-color': classColor(member.className),
    },
    onclick: () => onOpen(member),
  });
  const img = el('img', {
    src: url, alt: '', width: source.w, height: source.h, decoding: 'async', draggable: 'false',
    fetchpriority: row === 0 ? 'high' : 'low',
    style: {
      left: `${(-hit.x0 * scale).toFixed(1)}px`,
      top: `${(-hit.y0 * scale).toFixed(1)}px`,
      width: `${(source.w * scale).toFixed(1)}px`,
      height: `${(source.h * scale).toFixed(1)}px`,
    },
  });
  img.addEventListener('load', () => { loaded.add(url); btn.classList.add('is-loaded'); });
  img.addEventListener('error', () => { failed.add(url); rerender(); });
  btn.appendChild(img);
  if (row > 0) {
    btn.appendChild(el('span', { class: 'plate', 'aria-hidden': 'true' },
      el('b', { text: member.name }),
      el('i', { text: isAtCap(member, state.manifest) ? `item level ${ilvlText(member.ilvl)}` : `level ${member.level}` }),
    ));
  }
  return btn;
}

function caption(candidate, width, state, onOpen) {
  const { member } = candidate;
  const capped = isAtCap(member, state.manifest);
  return el('div', {
    class: 'cap', 'aria-hidden': 'true',
    style: { width: `${width}px`, '--class-color': classColor(member.className) },
    onclick: () => onOpen(member),
  },
    el('span', { class: 'cap-name', text: member.name }),
    el('span', { class: 'cap-sub', text: capped && member.ilvl
      ? `Level ${member.level} · ilvl ${ilvlText(member.ilvl)}`
      : `Level ${member.level}` }),
  );
}

export function renderStage(ui, state, onOpen) {
  const { stage, title, lineup, captions } = ui;
  const mode = stageMode(state);
  const rerender = () => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => renderStage(ui, state, onOpen));
  };

  if (!observed && 'ResizeObserver' in window) {
    observed = true;
    let width = stage.clientWidth;
    let height = stage.clientHeight;
    new ResizeObserver(() => {
      if (stage.clientWidth === width && stage.clientHeight === height) return;
      width = stage.clientWidth;
      height = stage.clientHeight;
      ui.rerenderStage?.();
    }).observe(stage);
    document.fonts?.ready?.then(() => {
      posterMeasureKey = null;
      lastPosterAppliedKey = null;
      fitPoster(stage, title);
    });
  }

  const maxPicks = STAGE.tiers[0].rows[0] + STAGE.tiers[0].rows[1];
  const candidates = mode === 'full' ? pick(state, maxPicks) : [];
  stage.classList.toggle('is-full', mode === 'full');
  stage.classList.toggle('is-slim', mode === 'slim');
  stage.classList.toggle('is-forever', mode === 'forever');
  stage.classList.toggle('is-bare', mode === 'full' && !!state.roster && !candidates.length);

  if (mode !== 'full' || !candidates.length) {
    lastSignature = null;
    clear(lineup);
    clear(captions);
    captions.hidden = true;
    fitPoster(stage, title);
    return;
  }

  const W = stage.clientWidth;
  const H = stage.clientHeight;
  const tier = tierFor(W);
  const picks = candidates.slice(0, tier.rows[0] + tier.rows[1]);
  const front = picks.slice(0, tier.rows[0]);
  let back = picks.slice(tier.rows[0]);
  if (back.length > 1 && back.length % 2 === front.length % 2) back = back.slice(0, -1);

  const signature = [state.guild, W, H, state.manifest?.config?.levelCap,
    ...[...front, ...back].map(c => `${c.url}:${c.member.level}:${c.member.ilvl}`)].join('|');
  if (signature === lastSignature && lineup.childElementCount) { fitPoster(stage, title, { W, H }); return; }
  lastSignature = signature;

  const spacing = Math.min(tier.spacing, (W - 24) / Math.max(front.length, back.length + 1));
  const frontGround = H + 14;
  const backGround = H - tier.lift;

  const lineupFrag = document.createDocumentFragment();
  const place = (row, list, ground, scale, zBase) => {
    const order = centreOut(list.length);
    const slots = new Array(list.length);
    list.forEach((c, i) => { slots[order[i]] = c; });
    slots.forEach((c, slot) => {
      const x = W / 2 + (slot - (list.length - 1) / 2) * spacing + jitter(c.member.id, row ? 8 : 3);
      const y = ground + jitter(c.member.id >> 3, 3);
      const z = zBase + (list.length - Math.abs(slot - (list.length - 1) / 2) * 2);
      lineupFrag.appendChild(figure(c, row, x, y, scale, Math.round(z), state, onOpen, rerender));
      if (row === 0) {
        lineupFrag.appendChild(el('span', {
          class: 'fig-shadow', 'aria-hidden': 'true',
          style: { left: `${x.toFixed(1)}px`, top: `${(frontGround - 9).toFixed(1)}px`, width: `${(300 * scale).toFixed(0)}px` },
        }));
      }
    });
    return slots;
  };

  place(1, back, backGround, tier.scale[1], 10);
  lineupFrag.appendChild(el('span', { class: 'fog', 'aria-hidden': 'true', style: { height: `${Math.round(tier.lift + 150 * tier.scale[1] * 2)}px` } }));
  const frontSlots = place(0, front, frontGround, tier.scale[0], 30);
  lineup.replaceChildren(lineupFrag);

  const capRow = el('div', { class: 'cap-row' });
  for (const c of frontSlots) capRow.appendChild(caption(c, Math.floor(spacing), state, onOpen));
  captions.replaceChildren(capRow, el('p', {
    class: 'stage-legend',
    text: 'In front: highest level, then item level at the cap.',
  }));
  captions.hidden = false;
  fitPoster(stage, title, { W, H });
}
