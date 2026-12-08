// Board space: KPI tiles, panels (resizable grid with saved layouts), compare mode, findings feed.
import { BOARDS } from './command.js';
import { badgeHtml, esc, problems } from './receipts.js';
import { line, columns, hbar, heat, table, tableRows, fmt, pct } from './charts.js';

export const BOARD_NAMES = { streets: 'Streets & safety', services: '311 & services', permits: 'Housing & permits', transit: 'Transit', supply: 'Data supply', feed: 'Findings feed' };
const SPAN = { line: [6, 3], columns: [6, 3], hbar: [6, 4], heat: [6, 3], table: [12, 4], empty: [4, 2], kpi: [3, 2] };
const MIN = [3, 2];

/* layouts in localStorage, inside try/catch (private windows and blocked storage use the default) */
export const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

export function renderBoard(host, ctx, city, board, { compact = false } = {}) {
  const wrap = document.createElement('section');
  wrap.setAttribute('aria-label', `${ctx.cityName(city)} ${BOARD_NAMES[board]}`);
  host.append(wrap);
  ctx.load(`${city}/${board}.json`).then((bd) => drawBoard(wrap, ctx, bd, compact)).catch((e) => {
    wrap.innerHTML = `<div class="panel"><div class="pb empty"><b>${esc(BOARD_NAMES[board])}: no data file</b>${esc(e.message)}</div></div>`;
    ctx.status(`board ${city}/${board}: ${e.message}`, true);
  });
  return wrap;
}

/* the KPI's visible value; the button's accessible name starts with the same text */
const kv = (k) => (k.format === 'pct' ? fmt(k.value, 'pct') : Number(k.value).toLocaleString('en-US', { maximumFractionDigits: 1 }));

function drawBoard(wrap, ctx, bd, compact) {
  const ok = [], blocked = [];
  for (const p of bd.panels) (problems(p).length ? blocked : ok).push(p);
  for (const p of blocked) ctx.status(`${p.id} withheld: ${problems(p).join('; ')}`, true);
  const kp = ok.filter((p) => p.kpi && p.badge !== 'Insufficient data');
  if (kp.length) {
    const k = document.createElement('div');
    k.className = 'kpis';
    k.innerHTML = kp.map((p) => `<div class="kpi"><div class="l">${esc(p.kpi.label)}</div>
      <button class="v num" data-rc="${esc(p.id)}" aria-label="${esc(kv(p.kpi))} ${esc(p.kpi.label)}, open receipt">${esc(kv(p.kpi))}</button>
      <div class="c">${p.kpi.change != null ? esc(pct(p.kpi.change)) + ' on the 12 months before' : '&nbsp;'}</div></div>`).join('');
    k.querySelectorAll('[data-rc]').forEach((b) => (b.onclick = () => ctx.receipt(ok.find((p) => p.id === b.dataset.rc))));
    wrap.append(k);
  }
  const grid = document.createElement('div');
  grid.className = 'grid';
  wrap.append(grid);
  const key = `ct.layout.${bd.city}.${bd.board}${compact ? '.c' : ''}`;
  const saved = store.get(key) || {};
  const cols = compact ? 6 : 12;
  for (const p of ok) {
    const [w0, h0] = saved[p.id] || SPAN[p.kind] || SPAN.empty;
    grid.append(panelEl(p, ctx, Math.min(cols, w0), h0, (w, h) => { saved[p.id] = [w, h]; store.set(key, saved); }, cols));
  }
}

export function panelEl(p, ctx, w, h, onSize, cols = 12) {
  const s = document.createElement('article');
  s.className = 'panel';
  s.tabIndex = 0;
  s.dataset.id = p.id;
  s.setAttribute('aria-labelledby', `t-${p.id}`);
  const size = () => { s.style.gridColumn = `span ${w}`; s.style.gridRow = `span ${h}`; };
  size();
  const hasData = p.badge !== 'Insufficient data' && p.data;
  s.innerHTML = `<header class="ph"><h2 id="t-${esc(p.id)}">${esc(p.title)}</h2>
    <div class="pmenu">${hasData ? '<button data-a="table" aria-pressed="false" title="View table (t)">table</button>' : ''}
    ${p.receipt ? '<button data-a="rc" title="Receipt (Enter)">receipt</button>' : ''}
    ${p.receipt?.dataset?.id ? '<button data-a="ex" title="Open in Explore">explore</button>' : ''}</div></header>
    <div class="pb"></div>
    <footer class="pf">${badgeHtml(p.badge)}${p.units ? `<span class="units">${esc(p.units)}</span>` : ''}${p.source ? `<span>Source: ${esc(p.source)}</span>` : ''}${p.note ? `<span>${esc(p.note)}</span>` : ''}</footer>
    <button class="resize" aria-label="Resize panel (Shift+arrow keys)" tabindex="-1"></button>`;
  const body = s.querySelector('.pb');
  let showTable = false;
  const draw = () => {
    body.innerHTML = '';
    if (!hasData) { body.innerHTML = `<div class="empty"><b>No number shown</b>${esc(p.reason || '')}</div>`; return; }
    if (showTable || p.kind === 'table') { const [hd, rows] = tableRows(p.kind, p.data); table(body, hd, rows); return; }
    const o = { units: p.units };   // the KPI's format (e.g. a share) is not the chart's
    ({ line, columns, hbar, heat }[p.kind] || (() => { body.textContent = `unknown chart kind ${p.kind}`; }))(body, p.data, o);
  };
  requestAnimationFrame(draw);
  const tb = s.querySelector('[data-a=table]');
  const toggle = () => { if (!tb) return; showTable = !showTable; tb.setAttribute('aria-pressed', String(showTable)); draw(); };
  if (tb) tb.onclick = toggle;
  const rc = s.querySelector('[data-a=rc]');
  if (rc) rc.onclick = () => ctx.receipt(p);
  const ex = s.querySelector('[data-a=ex]');
  if (ex) ex.onclick = () => ctx.go({ city: p.city, space: 'explore', ds: p.receipt.dataset.id });
  s.addEventListener('keydown', (e) => {
    if (e.target !== s) return;
    if (e.key === 'Enter' && p.receipt) { e.preventDefault(); ctx.receipt(p); }
    else if (e.key === 't') toggle();
    else if (e.shiftKey && e.key.startsWith('Arrow')) {
      e.preventDefault();
      if (e.key === 'ArrowRight') w = Math.min(cols, w + 1); if (e.key === 'ArrowLeft') w = Math.max(MIN[0], w - 1);
      if (e.key === 'ArrowDown') h += 1; if (e.key === 'ArrowUp') h = Math.max(MIN[1], h - 1);
      size(); onSize(w, h); draw();
    }
  });
  const handle = s.querySelector('.resize');
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const grid = s.parentElement, gr = grid.getBoundingClientRect();
    const cw = (gr.width + 8) / cols, rh = 88 + 8;
    const r0 = s.getBoundingClientRect();
    const mv = (ev) => {
      w = Math.max(MIN[0], Math.min(cols, Math.round((ev.clientX - r0.left + 8) / cw)));
      h = Math.max(MIN[1], Math.round((ev.clientY - r0.top + 8) / rh));
      size();
    };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); onSize(w, h); draw(); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  });
  new ResizeObserver(() => { if (!showTable && hasData && p.kind !== 'table') { clearTimeout(s._t); s._t = setTimeout(draw, 80); } }).observe(body);
  return s;
}

export function renderFeed(host, ctx, q) {
  ctx.load('feed.json').then((f) => {
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    const cards = f.cards.filter((c) => !problems(c).length)
      .filter((c) => !words.length || words.every((w) => `${c.title} ${c.topic} ${c.city} ${c.label || ''}`.toLowerCase().includes(w)));
    const withheld = f.cards.length - f.cards.filter((c) => !problems(c).length).length;
    host.innerHTML = `<p class="sub">${esc(f.week)}: ${cards.length} card${cards.length === 1 ? '' : 's'}${words.length ? ` matching "${esc(q)}"` : ''}${withheld ? `; ${withheld} withheld for a missing receipt or causal wording` : ''}</p><div class="cards"></div>`;
    const box = host.querySelector('.cards');
    for (const c of cards) {
      const d = document.createElement('article');
      d.className = 'card';
      d.innerHTML = `<div class="meta">${badgeHtml(c.badge)}<span>${esc(ctx.cityName(c.city))}</span><span>${esc(BOARD_NAMES[c.topic] || c.topic)}</span><span>${esc(c.week)}</span></div>
        <h3>${esc(c.title)}</h3>${c.comparison ? `<div class="units">${esc(c.comparison)}</div>` : ''}${c.limit ? `<div class="units">Limit: ${esc(c.limit)}</div>` : ''}
        <div><button data-a="rc">receipt</button></div>`;
      d.querySelector('[data-a=rc]').onclick = () => ctx.receipt(c);
      box.append(d);
    }
    if (!cards.length) box.innerHTML = `<div class="empty"><b>No card matches</b>Try another topic: crashes, 311, permits, transit, supply.</div>`;
  }).catch((e) => { host.innerHTML = `<div class="empty"><b>No feed file</b>${esc(e.message)}</div>`; });
}

export { BOARDS };
