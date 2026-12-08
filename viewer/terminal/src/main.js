// City Terminal shell: top bar, command bar, ticker, router, keys, inspector drawer, status line, themes.
// Board is in this bundle; Map, Explore, Lab and Sources are separate chunks loaded when first opened.
import { parse, suggest, HELP, CITIES, SPACES, BOARDS, CommandError } from './command.js';
import { format, parseHash } from './route.js';
import { esc, receiptRows, badgeHtml } from './receipts.js';
import { renderBoard, renderFeed, BOARD_NAMES, store } from './board.js';
import { fmt, pct } from './charts.js';

const CITY_NAME = { chi: 'Chicago', nyc: 'New York City', la: 'Los Angeles' };
const SPACE_NAME = { board: 'Board', map: 'Map', explore: 'Explore', lab: 'Lab', sources: 'Sources' };
const $ = (s) => document.querySelector(s);
const DATA = new URL('data/', location.href);
const cache = new Map();
let state = parseHash(location.hash);
let index = null;

const ctx = {
  cityName: (c) => CITY_NAME[c] || c,
  load(path) {
    if (!cache.has(path)) cache.set(path, fetch(new URL(path, DATA)).then((r) => { if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`); return r.json(); }));
    return cache.get(path);
  },
  url: (path) => new URL(path, DATA).href,
  go(s) { const h = format(s); if (location.hash === h) route(); else location.hash = h; },
  get state() { return state; },
  get index() { return index; },
  status,
  receipt: openReceipt,
  drawer: openDrawer,
};
window.__ct = ctx;   // for the Playwright checks only

function status(msg, isErr = false) {
  const s = $('#status');
  const ts = index ? `data built ${index.generated_utc} (commit ${String(index.commit).slice(0, 7)})` : '';
  s.innerHTML = `<span>${esc(ts)}</span><span class="${isErr ? 'err' : ''}">${esc(msg || '')}</span>`;
  if (isErr) console.warn(msg);
}

/* ---------- drawer ---------- */
let lastFocus = null;
function openDrawer(title, html) {
  lastFocus = document.activeElement;
  $('#drawerBody').innerHTML = `<h3>${title}</h3>${html}`;
  const d = $('#drawer');
  d.inert = false; d.classList.add('open');
  d.querySelector('.x').focus();
}
function closeDrawer() {
  const d = $('#drawer');
  if (!d.classList.contains('open')) return false;
  d.classList.remove('open'); d.inert = true;
  lastFocus?.focus?.();
  return true;
}
$('#drawer .x').onclick = closeDrawer;
function openReceipt(item) {
  if (!item) return;
  const rows = receiptRows(item.receipt, item.badge);
  openDrawer(`Receipt: ${esc(item.title)}`, `<dl class="rc">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`);
}

/* ---------- top bar ---------- */
function bar() {
  $('#cities').innerHTML = CITIES.map((c, i) => `<button data-city="${c}" aria-pressed="${state.city === c}" title="${CITY_NAME[c]} (Alt+Shift+${i + 1})">${c.toUpperCase()}</button>`).join('');
  $('#spaces').innerHTML = SPACES.map((s, i) => `<button data-space="${s}" aria-pressed="${state.space === s}" title="${SPACE_NAME[s]} (Alt+${i + 1})">${SPACE_NAME[s]}</button>`).join('');
  $('#cities').querySelectorAll('button').forEach((b) => (b.onclick = () => ctx.go({ ...keepFor(state.space), city: b.dataset.city })));
  $('#spaces').querySelectorAll('button').forEach((b) => (b.onclick = () => ctx.go({ city: state.city, space: b.dataset.space, board: state.board })));
}
const keepFor = (space) => (space === 'board' ? { space, board: state.board } : space === 'map' ? { space, layer: state.layer, mode: state.mode, geo: state.geo, from: state.from, to: state.to, q: state.q } : { space });

function theme(t) {
  if (t) { document.documentElement.dataset.theme = t; try { localStorage.setItem('ct.theme', t); } catch { /* storage blocked */ } }
  const cur = document.documentElement.dataset.theme;
  const b = $('#theme');
  b.textContent = cur === 'dark' ? 'light' : 'dark';
  b.setAttribute('aria-label', `Switch to ${b.textContent} theme`);
  dispatchEvent(new CustomEvent('ct-theme', { detail: cur }));
}
$('#theme').onclick = () => theme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

function clock() {
  const f = (tz) => new Date().toLocaleTimeString('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
  $('#clock').textContent = `CHI ${f('America/Chicago')}  NYC ${f('America/New_York')}  LA ${f('America/Los_Angeles')}`;
}

/* ---------- ticker: the KPI of every board of the current city ---------- */
async function ticker() {
  const city = state.city;
  const items = [];
  for (const b of BOARDS) {
    try {
      const bd = await ctx.load(`${city}/${b}.json`);
      for (const p of bd.panels) if (p.kpi && p.badge === 'Measured' && p.kpi.value != null)
        items.push(`<span class="tick">${city.toUpperCase()} ${esc(p.kpi.label)} <b>${esc(p.kpi.format === 'pct' ? fmt(p.kpi.value, 'pct') : Number(p.kpi.value).toLocaleString('en-US', { maximumFractionDigits: 1 }))}</b>${p.kpi.change != null ? ' ' + esc(pct(p.kpi.change)) : ''}</span>`);
    } catch { /* a missing board file is reported by the board itself */ }
  }
  if (city === state.city) $('#ticker').innerHTML = items.join('') || `<span class="tick">${esc(CITY_NAME[city])}: no headline number in this build</span>`;
}

/* ---------- command bar ---------- */
const cmd = $('#cmd'), sugg = $('#sugg');
let sel = -1;
function showSugg(list, err) {
  sel = -1;
  sugg.innerHTML = err ? `<li class="err" role="option" aria-selected="false">${esc(err)}</li>` : list.map((s) => `<li role="option" aria-selected="false">${esc(s)}</li>`).join('');
  sugg.hidden = !(err || list.length);
  cmd.setAttribute('aria-expanded', String(!sugg.hidden));
  sugg.querySelectorAll('li:not(.err)').forEach((li) => (li.onmousedown = (e) => { e.preventDefault(); cmd.value = li.textContent; run(); }));
}
function run() {
  const text = cmd.value;
  try {
    const r = parse(text, state);
    showSugg([]);
    cmd.value = '';
    if (r.help) { help(); return; }
    cmd.blur();
    ctx.go(r.state);
  } catch (e) {
    if (e instanceof CommandError) { showSugg([], e.message); status(e.message, true); } else throw e;
  }
}
cmd.addEventListener('input', () => showSugg(suggest(cmd.value)));
cmd.addEventListener('focus', () => showSugg(suggest(cmd.value)));
cmd.addEventListener('blur', () => setTimeout(() => showSugg([]), 100));
cmd.addEventListener('keydown', (e) => {
  const lis = [...sugg.querySelectorAll('li:not(.err)')];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!lis.length) return;
    e.preventDefault();
    sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + lis.length) % lis.length;
    lis.forEach((l, i) => l.setAttribute('aria-selected', String(i === sel)));
  } else if (e.key === 'Tab' && sel >= 0) { e.preventDefault(); cmd.value = lis[sel].textContent; showSugg(suggest(cmd.value)); }
  else if (e.key === 'Enter') { e.preventDefault(); if (sel >= 0) cmd.value = lis[sel].textContent; run(); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); showSugg([]); cmd.blur(); }
});
function help() {
  openDrawer('Commands', `<div class="help">${HELP.map(([c, d]) => `<div><code>${esc(c)}</code><br><span class="units">${esc(d)}</span></div>`).join('')}</div>
    <h3 style="margin-top:16px">Keys</h3><dl class="rc"><dt><kbd>/</kbd> <kbd>Ctrl K</kbd></dt><dd>command bar</dd><dt><kbd>Esc</kbd></dt><dd>close the bar, the inspector or a tooltip</dd>
    <dt><kbd>Alt 1..4</kbd></dt><dd>Board, Map, Explore, Lab</dd><dt><kbd>Alt Shift 1..3</kbd></dt><dd>CHI, NYC, LA</dd><dt>arrows</dt><dd>move between panels</dd>
    <dt><kbd>Enter</kbd></dt><dd>receipt of the focused panel</dd><dt><kbd>t</kbd></dt><dd>table view of the focused chart</dd><dt><kbd>Shift</kbd> arrows</dt><dd>resize the focused panel (saved)</dd></dl>
    <p class="units">Every view is a URL: copy the address bar to share what is on screen.</p>`);
}

/* ---------- global keys ---------- */
addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) { e.preventDefault(); cmd.focus(); cmd.select(); return; }
  if (e.key === 'Escape') { if (closeDrawer()) return; }
  if (e.altKey && /^Digit[1-5]$/.test(e.code)) {
    e.preventDefault();
    const n = +e.code.slice(5);
    if (e.shiftKey) { if (n <= 3) ctx.go({ ...keepFor(state.space), city: CITIES[n - 1] }); }
    else ctx.go({ city: state.city, space: SPACES[n - 1], board: state.board });
    return;
  }
  if (!typing && e.key.startsWith('Arrow') && !e.shiftKey && document.activeElement?.classList.contains('panel')) {
    const ps = [...document.querySelectorAll('.panel[tabindex]')];
    const cur = document.activeElement, r0 = cur.getBoundingClientRect();
    const dir = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key];
    let best = null, bd = Infinity;
    for (const p of ps) {
      if (p === cur) continue;
      const r = p.getBoundingClientRect();
      const dx = r.left + r.width / 2 - (r0.left + r0.width / 2), dy = r.top + r.height / 2 - (r0.top + r0.height / 2);
      if (dx * dir[0] + dy * dir[1] <= 0) continue;
      const d = Math.abs(dx) * (dir[1] ? 2 : 1) + Math.abs(dy) * (dir[0] ? 2 : 1);
      if (d < bd) { bd = d; best = p; }
    }
    if (best) { e.preventDefault(); best.focus(); best.scrollIntoView({ block: 'nearest' }); }
  }
});

/* ---------- spaces ---------- */
const chunks = {};
const LOADERS = { map: () => import('./map.js'), explore: () => import('./explore.js'), lab: () => import('./lab.js'), sources: () => import('./sources.js') };
const lazy = (name) => (chunks[name] ||= LOADERS[name]());
let teardown = null;

async function route() {
  state = parseHash(location.hash);
  if (format(state) !== location.hash) history.replaceState(null, '', format(state));
  bar();
  document.title = `City Terminal · ${CITY_NAME[state.city]} · ${SPACE_NAME[state.space]}`;
  if (teardown) { try { teardown(); } catch { /* old view already gone */ } teardown = null; }
  const main = $('#main');
  main.innerHTML = '';
  ticker();
  const sp = document.createElement('div');
  sp.className = 'space';
  main.append(sp);
  if (state.space === 'board') boardSpace(sp);
  else {
    sp.innerHTML = `<p class="units">loading ${esc(SPACE_NAME[state.space])}</p>`;
    try {
      const m = await lazy(state.space);
      if (!main.contains(sp)) return;
      sp.innerHTML = '';
      teardown = await m.render(sp, ctx, state);
    } catch (e) {
      sp.innerHTML = `<div class="empty"><b>${esc(SPACE_NAME[state.space])} could not load</b>${esc(e.message)}</div>`;
      status(`${state.space}: ${e.message}`, true);
    }
  }
  status(`${CITY_NAME[state.city]} · ${SPACE_NAME[state.space]}`);
}

function boardSpace(sp) {
  const b = state.board === 'feed' || BOARDS.includes(state.board) ? state.board : 'streets';
  const tabs = [...BOARDS, 'feed'].map((x) => `<button data-b="${x}" aria-pressed="${x === b}">${esc(BOARD_NAMES[x])}</button>`).join('');
  const cmp = state.compare;
  sp.innerHTML = `<div class="space-head"><h1>${cmp ? `${esc(CITY_NAME[state.city])} vs ${esc(CITY_NAME[cmp])}` : esc(CITY_NAME[state.city])}</h1>
    <nav class="tabs" aria-label="Board">${tabs}</nav>
    ${cmp ? `<button data-x="1">close compare</button>` : `<button data-cmp="1" title="compare with another city">compare</button>`}</div><div class="bd"></div>`;
  sp.querySelectorAll('[data-b]').forEach((t) => (t.onclick = () => ctx.go({ ...state, board: t.dataset.b, q: undefined })));
  sp.querySelector('[data-x]')?.addEventListener('click', () => ctx.go({ city: state.city, space: 'board', board: b }));
  sp.querySelector('[data-cmp]')?.addEventListener('click', () => ctx.go({ city: state.city, compare: CITIES.find((c) => c !== state.city), space: 'board', board: b }));
  const host = sp.querySelector('.bd');
  if (b === 'feed') { renderFeed(host, ctx, state.q); return; }
  if (cmp) {
    host.className = 'split';
    for (const c of [state.city, cmp]) {
      const col = document.createElement('section');
      col.innerHTML = `<h2 style="font-size:15px;margin:0 0 8px">${esc(CITY_NAME[c])}</h2>`;
      host.append(col);
      renderBoard(col, ctx, c, b, { compact: true });
    }
  } else renderBoard(host, ctx, state.city, b);
}

addEventListener('hashchange', route);
(async () => {
  theme();
  clock(); setInterval(clock, 30000);
  try { index = await ctx.load('index.json'); } catch (e) { status(`no index.json: ${e.message}`, true); }
  route();
})();

export { ctx, badgeHtml };
