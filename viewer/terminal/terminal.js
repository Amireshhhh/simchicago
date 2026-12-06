// City Terminal: browse, filter, plot, map and auto-analyse any dataset of the Chicago, NYC and LA open-data portals.
import { CITIES, soql, resourceUrl, loadCatalog, roles, whereClause, and, q, portalPage } from './soda.js';
import { lineChart, hbar, columns, mapView, fmt, fmtInt, fmtMonth, S, tip } from './charts.js';
import { renderFindings } from './findings.js';

const $ = (s, r = document) => r.querySelector(s);
const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const strip = (s) => String(s ?? '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const FEATURED = {
  chi: ['ijzp-q8t2', '85ca-t3if', 'v6vf-nfxy', 'ydr8-5enu', 'r5kz-chrr', '4ijn-s7e5', '6iiy-9s97', 'jyb9-n7fm', 'dpt3-jri9', '22u3-xenr', 'u6pd-qa9d', 'xzkq-xp2w'],
  nyc: ['erm2-nwe9', 'h9gi-nx95', 'qgea-i56i', '43nn-pn8j', 'wvxf-dwi5', 'ipu4-2q9a', 'wz6d-d3jb', '8wbx-tsch'],
  la: ['2nrs-mtv8', 'k7nn-b2ep', 'd5tf-ez2w', '6rrh-rzua', 'pi9x-tg5x', 'u82d-eh7z', 'dik5-hwp6'],
};
const WINDOWS = [['all', 0], ['10Y', 3650], ['5Y', 1826], ['1Y', 365], ['90D', 90], ['30D', 30]];

const st = { city: 'chi', catalogs: {}, cat: null, sort: 'views', onlyFresh: false, search: '', ds: null, tab: 'overview',
  filters: [], window: 0, dateField: null, explore: { group: null, measure: 'count', mfield: null, split: null, chart: 'auto' }, findings: null };
const status = (html) => { $('#status').innerHTML = html; };

// ================================================================== boot
async function boot() {
  document.querySelectorAll('.city').forEach((b) => b.addEventListener('click', () => go(b.dataset.city === 'findings' ? '#/findings' : `#/${b.dataset.city}`)));
  $('#sort').addEventListener('change', (e) => { st.sort = e.target.value; renderList(); });
  $('#onlyFresh').addEventListener('change', (e) => { st.onlyFresh = e.target.checked; renderList(); });
  const cmd = $('#cmd');
  cmd.addEventListener('input', () => { st.search = cmd.value.trim(); if (!/^(chi|nyc|la|find|findings)$/i.test(st.search)) renderList(); });
  cmd.addEventListener('keydown', (e) => { if (e.key === 'Enter') command(cmd.value.trim()); if (e.key === 'Escape') { cmd.value = ''; st.search = ''; renderList(); cmd.blur(); } });
  addEventListener('keydown', (e) => {
    if (e.altKey && ['1', '2', '3', '4'].includes(e.key)) { e.preventDefault(); go(['#/chi', '#/nyc', '#/la', '#/findings'][+e.key - 1]); }
    if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'SELECT') { e.preventDefault(); cmd.focus(); cmd.select(); }
    if (e.key === 'Escape' && document.activeElement.tagName !== 'INPUT' && st.ds) go(`#/${st.city}`);
  });
  addEventListener('hashchange', route);
  setInterval(clock, 1000); clock();
  fetch('data/chicago_findings.json').then((r) => r.json()).then((j) => { st.findings = j; ticker(); }).catch(() => {});
  await route();
}
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
function clock() {
  const t = (tz) => new Date().toLocaleTimeString('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
  $('#clock').innerHTML = `CHI <b>${t('America/Chicago')}</b> NYC <b>${t('America/New_York')}</b> LA <b>${t('America/Los_Angeles')}</b>`;
}
function command(s) {
  const low = s.toLowerCase();
  if (['chi', 'chicago'].includes(low)) return go('#/chi');
  if (['nyc', 'ny', 'new york'].includes(low)) return go('#/nyc');
  if (['la', 'los angeles'].includes(low)) return go('#/la');
  if (['find', 'findings', 'transit', 'cta'].includes(low)) return go('#/findings');
  const m = low.match(/^([a-z0-9]{4}-[a-z0-9]{4})$/);
  if (m) { const city = Object.keys(st.catalogs).find((c) => st.catalogs[c].byId[m[1]]) || st.city; return go(`#/${city}/${m[1]}`); }
  const first = filtered()[0]; if (first) go(`#/${st.city}/${first.id}`);
}

async function ensureCatalog(city) {
  if (st.catalogs[city]) return st.catalogs[city];
  status(`<span class="spin"></span>loading ${CITIES[city].portal} catalog…`);
  const c = await loadCatalog(city);
  c.byId = Object.fromEntries(c.datasets.map((d) => [d.id, d]));
  st.catalogs[city] = c; ticker();
  return c;
}

async function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const city = parts[0] === 'findings' ? 'findings' : (CITIES[parts[0]] ? parts[0] : 'chi');
  document.querySelectorAll('.city').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.city === city)));
  if (city === 'findings') {
    $('#main').classList.add('wide'); st.ds = null;
    const view = $('#view'); view.scrollTop = 0;
    if (!st.findings) { try { st.findings = await (await fetch('data/chicago_findings.json')).json(); } catch (e) { view.innerHTML = `<div class="err">findings data missing: ${esc(e.message)}</div>`; return; } }
    renderFindings(view, st.findings);
    status(`<span class="k">CHI TRANSIT FINDINGS</span><span>computed from the SimChicago polling archive ${esc(st.findings.coverage.stats_dates.join(' → '))}</span><span>generated ${esc(st.findings.generated_utc)}</span>`);
    return;
  }
  $('#main').classList.remove('wide');
  if (city !== st.city) { st.city = city; st.cat = null; }
  try { await ensureCatalog(city); } catch (e) { $('#view').innerHTML = `<div class="err">Could not load the ${CITIES[city].name} catalog: ${esc(e.message)}</div>`; return; }
  renderCats(); renderList();
  const id = parts[1];
  if (id) await openDataset(id, parts[2]);
  else { st.ds = null; renderHome(); }
}

// ================================================================== ticker
function ticker() {
  const items = [];
  for (const [k, c] of Object.entries(st.catalogs)) {
    const s = c.summary;
    items.push(`<span><b>${CITIES[k].code}</b> ${fmtInt(s.datasets)} datasets · <span class="up">${fmtInt(s.status.fresh)} on schedule</span> · <span class="dn">${fmtInt((s.status.overdue || 0) + (s.status.late || 0))} late/overdue</span> · ${fmtInt(s.updated_within_7d)} updated in 7 d</span>`);
  }
  const f = st.findings;
  if (f) {
    items.push(`<span><b>CTA BUS</b> ${fmtInt(f.excess_wait.excess_rider_hours)} rider-hours of excess waiting per weekday (uneven spacing)</span>`);
    items.push(`<span><b>CTA BUS</b> ${fmtInt(f.slowdown.bus_hours_per_weekday)} bus-hours/weekday lost to daytime slowdown = ${(f.slowdown.share * 100).toFixed(1)}% of scheduled bus-hours</span>`);
    const d = f.crash_overlap.deciles; items.push(`<span><b>SAFETY</b> slowest-decile bus segments: ${(d[9].ka_2025 / d[0].ka_2025).toFixed(1)}× the 2025 fatal+serious crashes of the fastest decile</span>`);
  }
  const html = items.join('');
  $('#ticker').innerHTML = html + html;
}

// ================================================================== side list
function filtered() {
  const c = st.catalogs[st.city]; if (!c) return [];
  const terms = st.search.toLowerCase().split(/\s+/).filter(Boolean);
  let xs = c.datasets.filter((d) => (!st.cat || d.category === st.cat) && (!st.onlyFresh || d.status === 'fresh'));
  if (terms.length) {
    xs = xs.map((d) => {
      const n = d.name.toLowerCase(), hay = `${n} ${(d.description || '').toLowerCase()} ${(d.category || '').toLowerCase()} ${(d.owner || '').toLowerCase()} ${d.id}`;
      if (!terms.every((t) => hay.includes(t))) return null;
      const sc = terms.reduce((a, t) => a + (n.includes(t) ? 10 : 1), 0) + Math.log10(1 + (d.views_month || 0));
      return [sc, d];
    }).filter(Boolean).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
    return xs;
  }
  const by = { views: (a, b) => (b.views_month || 0) - (a.views_month || 0), updated: (a, b) => String(b.updated).localeCompare(String(a.updated)), name: (a, b) => a.name.localeCompare(b.name) }[st.sort];
  return xs.sort(by);
}
function renderCats() {
  const c = st.catalogs[st.city]; const counts = {};
  for (const d of c.datasets) counts[d.category || 'Uncategorized'] = (counts[d.category || 'Uncategorized'] || 0) + 1;
  const box = $('#cats'); box.innerHTML = '';
  const all = h(`<button class="chip" aria-pressed="${!st.cat}">All ${c.datasets.length}</button>`); all.onclick = () => { st.cat = null; renderCats(); renderList(); }; box.appendChild(all);
  for (const [k, n] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
    const b = h(`<button class="chip" aria-pressed="${st.cat === k}">${esc(k)} ${n}</button>`); b.onclick = () => { st.cat = st.cat === k ? null : k; renderCats(); renderList(); }; box.appendChild(b);
  }
  $('#sideTitle').textContent = `${CITIES[st.city].portal} · ${c.datasets.length} datasets`;
}
function age(days) { if (days == null) return '–'; if (days < 1) return `${Math.round(days * 24)}h`; if (days < 60) return `${Math.round(days)}d`; if (days < 730) return `${Math.round(days / 30.4)}mo`; return `${(days / 365.25).toFixed(1)}y`; }
function renderList() {
  const xs = filtered(), list = $('#list');
  $('#count').textContent = `${xs.length}`;
  list.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const d of xs.slice(0, 400)) {
    const b = h(`<button class="item" role="option" aria-current="${st.ds && st.ds.id === d.id}"><div class="t">${esc(d.name)}</div>
      <div class="m"><span class="badge ${d.status}">${d.status}</span><span>upd ${age(d.age_days)} ago</span><span>${fmtInt(d.views_month)} views/30d</span><span>${d.id}</span></div></button>`);
    b.onclick = () => go(`#/${st.city}/${d.id}`);
    frag.appendChild(b);
  }
  list.appendChild(frag);
  if (xs.length > 400) list.appendChild(h(`<div class="empty">${xs.length - 400} more: refine the search</div>`));
}

// ================================================================== city home board
function renderHome() {
  const city = CITIES[st.city], c = st.catalogs[st.city], s = c.summary, view = $('#view');
  view.scrollTop = 0;
  const feat = FEATURED[st.city].map((id) => c.byId[id]).filter(Boolean);
  const top = [...c.datasets].sort((a, b) => (b.views_month || 0) - (a.views_month || 0)).filter((d) => !feat.includes(d)).slice(0, 6);
  const live = (s.status.fresh || 0), lateN = (s.status.late || 0) + (s.status.overdue || 0), sched = live + lateN;
  view.innerHTML = '';
  view.appendChild(h(`<div><div class="hero"><h1>${city.name} · ${city.portal}</h1>
    <p>Every dataset on <a href="https://${city.domain}" target="_blank" rel="noopener">${city.domain}</a> (catalog read ${esc(String(c.fetched_utc).slice(0, 10))}). Pick one on the left or search with <span class="mono">/</span>. Each dataset opens with an automatic profile: volume over time, the trend, its biggest categories and who is rising, the weekly and daily rhythm, a map, and plain-language findings with the exact query behind every number. Queries run live against the portal from your browser.</p></div>
    <div class="tiles">
      <div class="tile"><div class="k">datasets</div><div class="v">${fmtInt(s.datasets)}</div><div class="s">tables, maps and files with a schema</div></div>
      <div class="tile"><div class="k">on schedule</div><div class="v">${sched ? Math.round((100 * live) / sched) : 0}%</div><div class="s">${fmtInt(live)} of ${fmtInt(sched)} that declare an update frequency</div></div>
      <div class="tile"><div class="k">late or overdue</div><div class="v">${fmtInt(lateN)}</div><div class="s">older than their declared frequency allows</div></div>
      <div class="tile"><div class="k">updated in 7 days</div><div class="v">${fmtInt(s.updated_within_7d)}</div><div class="s">median age ${age(s.median_age_days)}</div></div>
      <div class="tile"><div class="k">older than 5 years</div><div class="v">${fmtInt(s.older_than_5y)}</div><div class="s">last changed before ${new Date().getFullYear() - 5}</div></div>
    </div>
    <div class="pad"><div class="panel" style="padding:0"><h2>Start here</h2><p class="cap">The city's core operational datasets, then the most viewed this month.</p><div class="feat" id="feat"></div></div></div>
    <div class="grid2"><div class="panel"><h2>What the portal holds</h2><p class="cap">Datasets per category (click a bar to filter the list).</p><div id="catChart"></div></div>
      <div class="panel"><h2>Most overdue daily datasets</h2><p class="cap">Declared "daily" yet not updated for the longest time. Age = days since the portal last recorded a change.</p><div id="overdue"></div></div></div></div>`));
  const fbox = $('#feat');
  for (const d of [...feat, ...top]) {
    const b = h(`<button><div class="t">${esc(d.name)}</div><div class="d">${esc(strip(d.description).slice(0, 220))}</div><div class="m"><span class="badge ${d.status}">${d.status}</span><span>${fmtInt(d.views_month)} views/30d</span><span>${d.id}</span></div></button>`);
    b.onclick = () => go(`#/${st.city}/${d.id}`); fbox.appendChild(b);
  }
  const counts = {}; for (const d of c.datasets) counts[d.category || 'Uncategorized'] = (counts[d.category || 'Uncategorized'] || 0) + 1;
  hbar($('#catChart'), { rows: Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => ({ label: k, value: v, onClick: () => { st.cat = k; renderCats(); renderList(); } })), valueFmt: fmtInt, labelWidth: 220 });
  const od = c.datasets.filter((d) => d.period_days === 1 && d.status === 'overdue').sort((a, b) => b.age_days - a.age_days).slice(0, 12);
  hbar($('#overdue'), { rows: od.map((d) => ({ label: d.name, value: d.age_days, onClick: () => go(`#/${st.city}/${d.id}`), note: d.owner || '' })), valueFmt: (v) => `${fmtInt(v)} d`, color: S[2], labelWidth: 240 });
  status(`<span class="k">${city.code}</span><span>${fmtInt(s.datasets)} datasets</span><span>${city.domain}</span><span>keys: / search · Alt+1..4 switch · Esc back</span>`);
}

// ================================================================== dataset
async function openDataset(id, tab) {
  const c = st.catalogs[st.city];
  let d = c.byId[id];
  if (!d) { // not in the bundled catalog: read the portal's metadata
    try {
      const m = await (await fetch(`https://${CITIES[st.city].domain}/api/views/${id}.json`)).json();
      d = { id, name: m.name, description: m.description, category: m.category, owner: m.attribution, updated: m.rowsUpdatedAt ? new Date(m.rowsUpdatedAt * 1000).toISOString() : null, status: 'static',
        columns: (m.columns || []).map((x) => ({ name: x.name, field: x.fieldName, type: ({ calendar_date: 'Calendar date', number: 'Number', text: 'Text', point: 'Point', checkbox: 'Checkbox', date: 'Date' })[x.dataTypeName] || x.dataTypeName })) };
    } catch (e) { $('#view').innerHTML = `<div class="err">Dataset ${esc(id)} is not in the ${CITIES[st.city].name} catalog and its metadata could not be read: ${esc(e.message)}</div>`; return; }
  }
  if (!st.ds || st.ds.id !== id) {
    st.ds = d; st.R = roles(d.columns); st.filters = []; st.window = 0; st.dateField = st.R.date?.field || null;
    st.explore = { group: st.R.date ? '@month' : (st.R.cats[0]?.field || null), measure: 'count', mfield: st.R.measures[0]?.field || null, split: null };
  }
  st.tab = tab || 'overview';
  renderList();
  renderDataset();
}
const dateCol = () => st.R.dates.find((c) => c.field === st.dateField) || null;
const W = () => whereClause(st.filters, dateCol(), st.window);
const colByField = (f) => st.R.cols.find((c) => c.field === f);

function renderDataset() {
  const d = st.ds, city = CITIES[st.city], view = $('#view');
  view.scrollTop = 0; view.innerHTML = '';
  const head = h(`<div class="dshead"><div class="crumb">${city.code} › ${esc(d.category || 'Uncategorized')} › ${d.id}</div><h1>${esc(d.name)}</h1>
    <div class="desc" id="desc">${esc(strip(d.description) || 'No description published.')}</div>
    <div class="meta"><span>owner <b>${esc(d.owner || '–')}</b></span><span>updated <b>${esc(String(d.updated || '').slice(0, 10))}</b> (${age(d.age_days)} ago)</span><span>declared <b>${esc(d.declared || '–')}</b></span><span class="badge ${d.status}">${d.status}</span><span><b>${d.columns.length}</b> columns</span><span id="rowcount"></span>
      <a href="${portalPage(city.domain, d.id)}" target="_blank" rel="noopener">open on portal ↗</a><a href="${resourceUrl(city.domain, d.id, { limit: 1000 }, 'csv')}" target="_blank" rel="noopener">CSV ↗</a></div>
    <div class="tabs" role="tablist">${['overview', 'explore', 'map', 'columns', 'rows'].map((t) => `<button class="tab" role="tab" data-t="${t}" aria-selected="${st.tab === t}">${t}</button>`).join('')}</div></div>`);
  head.querySelector('#desc').onclick = (e) => e.currentTarget.classList.toggle('open');
  head.querySelectorAll('.tab').forEach((b) => b.onclick = () => { history.replaceState(null, '', `#/${st.city}/${d.id}/${b.dataset.t}`); st.tab = b.dataset.t; renderDataset(); });
  view.appendChild(head);
  view.appendChild(controlsBar());
  const body = h('<div id="dsbody"></div>'); view.appendChild(body);
  ({ overview: renderOverview, explore: renderExplore, map: renderMapTab, columns: renderColumns, rows: renderRows })[st.tab](body);
  status(`<span class="k">${city.code} · ${d.id}</span><span>${esc(d.name)}</span><span>WHERE ${esc(W() || '(none)')}</span>`);
}

// ------------------------------------------------------------------ filter bar (shared by every tab)
function controlsBar() {
  const bar = h('<div class="controls"></div>');
  if (st.R.dates.length) {
    const sel = h(`<select title="date column used for time charts and the window">${st.R.dates.map((c) => `<option value="${c.field}" ${c.field === st.dateField ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>`);
    sel.onchange = () => { st.dateField = sel.value; renderDataset(); };
    bar.append(h('<span>time</span>'), sel);
    const seg = h('<div class="seg" role="group" aria-label="time window"></div>');
    for (const [lab, days] of WINDOWS) { const b = h(`<button aria-pressed="${st.window === days}">${lab}</button>`); b.onclick = () => { st.window = days; renderDataset(); }; seg.appendChild(b); }
    bar.appendChild(seg);
  }
  for (const [i, f] of st.filters.entries()) {
    const c = colByField(f.field);
    const p = h(`<span class="pill">${esc(c?.name || f.field)} <b>${esc({ contains: '∋', starts: 'starts', null: 'is empty', notnull: 'not empty' }[f.op] || f.op)}</b> ${f.op === 'null' || f.op === 'notnull' ? '' : esc(f.value)}<button title="remove">×</button></span>`);
    p.querySelector('button').onclick = () => { st.filters.splice(i, 1); renderDataset(); };
    bar.appendChild(p);
  }
  const add = h('<button class="btn">+ filter</button>');
  add.onclick = () => { add.replaceWith(filterForm()); };
  bar.appendChild(add);
  if (st.filters.length || st.window) { const clr = h('<button class="btn">clear</button>'); clr.onclick = () => { st.filters = []; st.window = 0; renderDataset(); }; bar.appendChild(clr); }
  return bar;
}
function filterForm() {
  const f = h(`<span style="display:inline-flex;gap:6px;align-items:center"><select class="fc">${st.R.cols.filter((c) => !['MultiPolygon', 'Polygon', 'MultiLine', 'Line', 'Point', 'Location', 'MultiPoint'].includes(c.type)).map((c) => `<option value="${c.field}">${esc(c.name)}</option>`).join('')}</select>
    <select class="fo"><option value="=">=</option><option value="!=">≠</option><option value="contains">contains</option><option value="starts">starts with</option><option value=">">&gt;</option><option value=">=">≥</option><option value="<">&lt;</option><option value="<=">≤</option><option value="notnull">not empty</option><option value="null">empty</option></select>
    <input class="fv" type="text" list="fvlist" placeholder="value"><datalist id="fvlist"></datalist><button class="btn primary">apply</button></span>`);
  const fc = f.querySelector('.fc'), fv = f.querySelector('.fv'), dl = f.querySelector('datalist');
  const suggest = async () => {
    dl.innerHTML = ''; const c = colByField(fc.value); if (!c || !['Text', 'Number', 'Checkbox'].includes(c.type)) return;
    try {
      const r = await soql(CITIES[st.city].domain, st.ds.id, { select: `${c.field} as k, count(*) as n`, where: W(), group: c.field, order: 'n DESC', limit: 30 });
      dl.innerHTML = r.filter((x) => x.k != null).map((x) => `<option value="${esc(x.k)}">${fmtInt(+x.n)} rows</option>`).join('');
    } catch {}
  };
  fc.onchange = suggest; suggest();
  const apply = () => {
    const c = colByField(fc.value), op = f.querySelector('.fo').value;
    if (!['null', 'notnull'].includes(op) && fv.value === '') { fv.focus(); return; }
    st.filters.push({ field: c.field, type: c.type, op, value: fv.value }); renderDataset();
  };
  f.querySelector('button').onclick = apply; fv.onkeydown = (e) => { if (e.key === 'Enter') apply(); };
  setTimeout(() => fc.focus(), 0);
  return f;
}
const drill = (field, value) => { const c = colByField(field); st.filters.push({ field, type: c?.type || 'Text', op: value == null ? 'null' : '=', value: value ?? '' }); renderDataset(); };

// ------------------------------------------------------------------ helpers
const api = (params) => soql(CITIES[st.city].domain, st.ds.id, params);
const qlink = (params, text = 'query ↗') => `<a class="qlink" target="_blank" rel="noopener" href="${esc(resourceUrl(CITIES[st.city].domain, st.ds.id, params))}">${text}</a>`;
const errBox = (e) => `<div class="err">${esc(e.message || e)}</div>`;
const toDate = (s) => { const d = new Date(String(s).slice(0, 10) + 'T00:00:00Z'); return isNaN(d) ? null : d; };
const ym = (d) => d.getUTCFullYear() * 12 + d.getUTCMonth();
const pct = (x, d = 1) => (x == null || !isFinite(x) ? '–' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%`);
const share = (x, d = 1) => (x == null || !isFinite(x) ? '–' : `${(x * 100).toFixed(d)}%`);

// ================================================================== OVERVIEW: auto profile + findings
async function renderOverview(body) {
  const dc = dateCol(), R = st.R, where = W();
  body.innerHTML = `<div class="finds" id="finds"><div class="find"><div class="fv"><span class="spin"></span></div><div><div class="ft">Profiling ${esc(st.ds.name)}…</div><div class="fl">running summary, time-series, category, rhythm and numeric queries against ${CITIES[st.city].domain}</div></div><div></div></div></div>
    <div class="grid2" id="ovgrid"></div>`;
  const grid = $('#ovgrid', body), finds = [];
  const panel = (title, cap, id, span) => { const p = h(`<div class="panel" ${span ? 'style="grid-column:1/-1"' : ''}><h2>${title}</h2><p class="cap">${cap}</p><div id="${id}"><div class="skel"></div></div><div class="label" id="${id}L" hidden></div></div>`); grid.appendChild(p); return p; };

  // ---- A. summary
  const sumP = { select: 'count(*) as n' + (dc ? `, min(${dc.field}) as lo, max(${dc.field}) as hi` : ''), where };
  let total = null, lo = null, hi = null;
  try {
    const r = (await api(sumP))[0]; total = +r.n; lo = dc && r.lo ? toDate(r.lo) : null; hi = dc && r.hi ? toDate(r.hi) : null;
    $('#rowcount').innerHTML = `rows <b>${fmtInt(total)}</b>${where ? ' (filtered)' : ''}`;
    finds.push({ v: fmtInt(total), t: `records${where ? ' matching the filters' : ''}`, l: dc && lo ? `From ${lo.toISOString().slice(0, 10)} to ${hi.toISOString().slice(0, 10)} by "${dc.name}".${hi > new Date(Date.now() + 2 * 864e5) ? ' The latest date is in the future: some records carry wrong or scheduled dates.' : ''}` : 'This table has no date column, so no time analysis is possible.', p: sumP });
    if (hi && hi <= new Date()) { const lag = (Date.now() - hi) / 864e5; finds.push({ v: age(lag), t: 'since the newest record', l: lag > 45 ? `No records dated after ${hi.toISOString().slice(0, 10)}${where ? ' within the filters' : ''}. The portal last changed this table ${age(st.ds.age_days)} ago, so it is ${lag > 400 ? 'historical or discontinued' : 'lagging'}.` : 'The table is current: new records keep arriving.', p: sumP });
    }
  } catch (e) { $('#finds', body).innerHTML = errBox(e); return; }
  if (!total) { $('#finds', body).innerHTML = '<div class="empty">No rows match. Remove a filter or widen the time window.</div>'; return; }

  const jobs = [];
  // ---- B. monthly series
  if (dc) {
    panel(`Records per month`, `Count of rows by month of "${esc(dc.name)}". Hover for values; the dashed line is the average month in the chart.`, 'ovSeries', true);
    const p = { select: `date_trunc_ym(${dc.field}) as m, count(*) as n`, where: and(where, `${dc.field} IS NOT NULL`, `${dc.field} <= ${q(new Date().toISOString().slice(0, 10) + 'T23:59:59')}`), group: 'm', order: 'm', limit: 5000 };
    jobs.push(api(p).then((rows) => {
      const pts = rows.map((r) => [toDate(r.m), +r.n]).filter((x) => x[0]);
      const avg = pts.reduce((a, x) => a + x[1], 0) / pts.length;
      lineChart($('#ovSeries'), { series: [{ name: 'records', color: S[0], points: pts.map(([d, n]) => [+d, n]), area: true, noDots: pts.length > 40 }], yFmt: fmt, xFmt: fmtMonth, refLines: [{ y: avg, label: `avg ${fmt(avg)}/month` }] });
      // findings from the series: last full month = month before the newest month present
      const byM = new Map(pts.map(([d, n]) => [ym(d), n]));
      const last = Math.max(...byM.keys()) - 1; // newest month may be partial
      const sumR = (a, b) => { let s = 0; for (let k = a; k <= b; k++) { if (!byM.has(k)) return null; s += byM.get(k); } return s; };
      const cur = sumR(last - 11, last), prev = sumR(last - 23, last - 12);
      const mname = (k) => fmtMonth(new Date(Date.UTC(Math.floor(k / 12), k % 12, 1)));
      if (cur != null && prev) finds.push({ v: pct(cur / prev - 1), t: 'change, last 12 full months vs the 12 before', l: `${fmtInt(cur)} records in ${mname(last - 11)} – ${mname(last)} against ${fmtInt(prev)} in ${mname(last - 23)} – ${mname(last - 12)}. The newest month is left out because it may be incomplete.`, p, tone: cur / prev - 1 });
      if (byM.has(last) && byM.has(last - 12) && byM.get(last - 12)) finds.push({ v: pct(byM.get(last) / byM.get(last - 12) - 1), t: `${mname(last)} vs ${mname(last - 12)}`, l: `Same month one year apart, which removes seasonality: ${fmtInt(byM.get(last))} against ${fmtInt(byM.get(last - 12))}.`, p });
      const peak = pts.reduce((a, b) => (b[1] > a[1] ? b : a));
      finds.push({ v: fmtInt(peak[1]), t: `busiest month: ${fmtMonth(peak[0])}`, l: `The highest monthly count in the selection, ${(peak[1] / avg).toFixed(1)}× the average month.`, p });
      // seasonality over complete years
      const yrs = {}; for (const [d, n] of pts) { const y = d.getUTCFullYear(); (yrs[y] ||= {})[d.getUTCMonth()] = n; }
      const full = Object.values(yrs).filter((m) => Object.keys(m).length === 12 && Object.values(m).every((x) => x > 0));
      if (full.length >= 2) {
        const avgM = Array.from({ length: 12 }, (_, i) => full.reduce((a, m) => a + m[i] / Object.values(m).reduce((x, y) => x + y, 0), 0) / full.length * 12);
        const iMax = avgM.indexOf(Math.max(...avgM)), iMin = avgM.indexOf(Math.min(...avgM));
        finds.push({ v: `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][iMax]}`, t: 'seasonal peak month', l: `Across ${full.length} complete years, ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][iMax]} runs ${pct(avgM[iMax] - 1, 0)} above a typical month and ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][iMin]} ${pct(avgM[iMin] - 1, 0)} below (each year's months as a share of that year, averaged).`, p });
      }
      const L = $('#ovSeriesL'); L.hidden = false;
      L.innerHTML = `<b>Reading it:</b> each point is one calendar month. ${cur != null && prev ? `The last 12 full months are ${pct(cur / prev - 1)} against the year before.` : ''} Drops in the latest month usually mean that month is still filling in. ${qlink(p)}`;
    }).catch((e) => { $('#ovSeries').innerHTML = errBox(e); }));
  }
  // ---- C. categories (+ movers on the first)
  const catCols = R.cats.slice(0, 4);
  catCols.forEach((c, i) => {
    panel(`By ${esc(c.name)}`, `Top 10 values and their share of all ${fmtInt(total)} rows${where ? ' in the selection' : ''}. Click a bar to filter by it.`, `ovCat${i}`);
    const p = { select: `${c.field} as k, count(*) as n`, where, group: c.field, order: 'n DESC', limit: 10 };
    jobs.push(api(p).then((rows) => {
      const rs = rows.map((r) => ({ k: r.k ?? null, n: +r.n }));
      hbar($(`#ovCat${i}`), { rows: rs.map((r) => ({ label: r.k == null ? '(empty)' : String(r.k), value: r.n, note: share(r.n / total) + ' of rows', onClick: () => drill(c.field, r.k) })), valueFmt: fmtInt, color: S[1], labelWidth: 200 });
      const top = rs[0]; if (!top) return;
      const t3 = rs.slice(0, 3).reduce((a, r) => a + r.n, 0);
      finds.push({ v: share(top.n / total), t: `of rows: ${c.name} = "${top.k ?? '(empty)'}"`, l: `The top 3 values of ${c.name} cover ${share(t3 / total)} of rows.${rs.length === 10 && rs[9].n / total > 0.02 ? ' The distribution has a long tail beyond these.' : ''}`, p });
      const L = $(`#ovCat${i}L`); L.hidden = false; L.innerHTML = `<b>Reading it:</b> "${esc(top.k ?? '(empty)')}" alone is ${share(top.n / total)} of rows; the top 3 are ${share(t3 / total)}. ${qlink(p)}`;
      if (i === 0 && dc && hi) return movers(c, hi, where).then((m) => { if (m) finds.push(...m); });
    }).catch((e) => { $(`#ovCat${i}`).innerHTML = errBox(e); }));
  });
  // ---- D. weekly x hourly rhythm (last 365 days of data)
  if (dc && hi) {
    panel('Weekly and daily rhythm', `Rows by weekday and hour of "${esc(dc.name)}" over the latest 365 days of data. Darker = more records.`, 'ovRhythm', true);
    const from = new Date(+hi - 365 * 864e5).toISOString().slice(0, 10);
    const p = { select: `date_extract_dow(${dc.field}) as d, date_extract_hh(${dc.field}) as hh, count(*) as n`, where: and(where, `${dc.field} >= ${q(from + 'T00:00:00')}`), group: 'd, hh', limit: 500 };
    jobs.push(api(p).then((rows) => {
      const M = Array.from({ length: 7 }, () => Array(24).fill(0)); let tot = 0;
      for (const r of rows) { const dd = +r.d, hh = +r.hh; if (dd >= 0 && dd < 7 && hh >= 0 && hh < 24) { M[dd][hh] += +r.n; tot += +r.n; } }
      if (!tot) { $('#ovRhythm').innerHTML = '<div class="empty">no rows in the latest 365 days</div>'; return; }
      const h0 = M.reduce((a, row) => a + row[0], 0) / tot;
      const hasTime = h0 < 0.6;
      heat($('#ovRhythm'), M, hasTime);
      const byD = M.map((row) => row.reduce((a, b) => a + b, 0)), dMax = byD.indexOf(Math.max(...byD)), dMin = byD.indexOf(Math.min(...byD));
      finds.push({ v: DOW[dMax], t: 'busiest weekday', l: `${DOW[dMax]} has ${(byD[dMax] / byD[dMin]).toFixed(2)}× the records of ${DOW[dMin]} over the latest year of data.`, p });
      if (hasTime) {
        const byH = Array.from({ length: 24 }, (_, k) => M.reduce((a, row) => a + row[k], 0)), hMax = byH.indexOf(Math.max(...byH));
        const night = [22, 23, 0, 1, 2, 3, 4, 5].reduce((a, k) => a + byH[k], 0) / tot;
        finds.push({ v: `${String(hMax).padStart(2, '0')}:00`, t: 'peak hour', l: `${share(byH[hMax] / tot)} of records fall in the ${hMax}:00 hour; ${share(night)} fall between 22:00 and 06:00 (8 of 24 hours = 33% if spread evenly).`, p });
      }
      const L = $('#ovRhythmL'); L.hidden = false;
      L.innerHTML = hasTime ? `<b>Reading it:</b> rows are weekdays, columns are hours. Hover a cell for its count. ${qlink(p)}` : `<b>Note:</b> ${share(h0)} of timestamps sit at midnight, so this column stores dates without a time of day; only the weekday pattern is meaningful. ${qlink(p)}`;
    }).catch((e) => { $('#ovRhythm').innerHTML = errBox(e); }));
  }
  // ---- E. numeric columns
  const ms = R.measures.slice(0, 4);
  if (ms.length) {
    panel('Numeric columns', 'Average, minimum, maximum and total for each numeric column in the selection.', 'ovNum');
    const p = { select: ms.map((c, i) => `avg(${c.field}) as a${i}, min(${c.field}) as lo${i}, max(${c.field}) as hi${i}, sum(${c.field}) as s${i}, count(${c.field}) as n${i}`).join(', '), where };
    jobs.push(api(p).then(([r]) => {
      $('#ovNum').innerHTML = `<div class="tablewrap"><table class="t"><thead><tr><th>column</th><th class="r">filled</th><th class="r">average</th><th class="r">min</th><th class="r">max</th><th class="r">total</th></tr></thead><tbody>${ms.map((c, i) => `<tr><td>${esc(c.name)}</td><td class="r">${share(+r['n' + i] / total, 0)}</td><td class="r">${fmt(+r['a' + i])}</td><td class="r">${fmt(+r['lo' + i])}</td><td class="r">${fmt(+r['hi' + i])}</td><td class="r">${fmt(+r['s' + i])}</td></tr>`).join('')}</tbody></table></div>`;
      ms.forEach((c, i) => { const a = +r['a' + i], mx = +r['hi' + i]; if (a > 0 && mx > 50 * a) finds.push({ v: `${fmt(mx / a)}×`, t: `max vs average: ${c.name}`, l: `The largest value (${fmt(mx)}) is ${fmt(mx / a)} times the average (${fmt(a)}): a few extreme records dominate the total, or there are data-entry errors. Sort by this column in Rows to inspect them.`, p }); });
      const L = $('#ovNumL'); L.hidden = false; L.innerHTML = `<b>Reading it:</b> "filled" is the share of rows where the column is not empty. ${qlink(p)}`;
    }).catch((e) => { $('#ovNum').innerHTML = errBox(e); }));
  }
  await Promise.allSettled(jobs);
  // ---- render findings (stable order)
  const fl = $('#finds', body); fl.innerHTML = '';
  for (const f of finds) {
    fl.appendChild(h(`<div class="find"><div class="fv" style="color:${f.tone == null ? 'var(--text-primary)' : f.tone >= 0 ? 'var(--good)' : 'var(--bad)'}">${esc(f.v)}</div><div><div class="ft">${esc(f.t)}</div><div class="fl">${esc(f.l)}</div></div><div class="fq">${qlink(f.p, 'evidence ↗')}</div></div>`));
  }
  status(`<span class="k">${CITIES[st.city].code} · ${st.ds.id}</span><span>${finds.length} automatic findings</span><span>WHERE ${esc(where || '(none)')}</span>`);
}

// biggest risers and fallers of a category: latest 365 days of data vs the 365 before
async function movers(c, hi, where) {
  const d1 = new Date(+hi - 365 * 864e5).toISOString().slice(0, 10), d0 = new Date(+hi - 730 * 864e5).toISOString().slice(0, 10), dc = dateCol();
  const base = { select: `${c.field} as k, count(*) as n`, group: c.field, order: 'n DESC', limit: 60 };
  const pA = { ...base, where: and(where, `${dc.field} > ${q(d1 + 'T00:00:00')}`) }, pB = { ...base, where: and(where, `${dc.field} > ${q(d0 + 'T00:00:00')}`, `${dc.field} <= ${q(d1 + 'T00:00:00')}`) };
  const [A, B] = await Promise.all([api(pA), api(pB)]);
  const b = new Map(B.map((r) => [r.k, +r.n]));
  const rows = A.map((r) => ({ k: r.k, a: +r.n, b: b.get(r.k) || 0 })).filter((r) => r.k != null && r.b >= 30 && r.a >= 30);
  if (rows.length < 3) return null;
  rows.forEach((r) => { r.d = r.a - r.b; r.g = r.a / r.b - 1; });
  const up = [...rows].sort((x, y) => y.d - x.d)[0], dn = [...rows].sort((x, y) => x.d - y.d)[0], out = [];
  const per = `${d1} – ${hi.toISOString().slice(0, 10)} vs the year before`;
  if (up && up.d > 0) out.push({ v: `+${fmtInt(up.d)}`, t: `biggest riser in ${c.name}: "${up.k}"`, l: `${fmtInt(up.b)} → ${fmtInt(up.a)} records (${pct(up.g)}), ${per}. Among the 60 most common values with ≥30 records in both years.`, p: pA, tone: 1 });
  if (dn && dn.d < 0) out.push({ v: `−${fmtInt(-dn.d)}`, t: `biggest faller in ${c.name}: "${dn.k}"`, l: `${fmtInt(dn.b)} → ${fmtInt(dn.a)} records (${pct(dn.g)}), ${per}.`, p: pB, tone: -1 });
  return out;
}

function heat(host, M, hasTime) {
  host.innerHTML = ''; host.classList.add('chart');
  const Wd = Math.max(300, host.clientWidth), cols = hasTime ? 24 : 1, l = 40, cw = (Wd - l - 10) / cols, ch = 20, Hh = 7 * ch + 22;
  const max = Math.max(...M.flat()), ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', `0 0 ${Wd} ${Hh}`); svg.setAttribute('height', Hh); host.appendChild(svg);
  const add = (tag, a) => { const e = document.createElementNS(ns, tag); for (const k in a) e.setAttribute(k, a[k]); svg.appendChild(e); return e; };
  for (let d = 0; d < 7; d++) {
    const t = add('text', { x: l - 8, y: d * ch + 14, 'text-anchor': 'end', class: 'vlabel' }); t.textContent = DOW[d];
    for (let k = 0; k < cols; k++) {
      const v = hasTime ? M[d][k] : M[d].reduce((a, b) => a + b, 0), mx = hasTime ? max : Math.max(...M.map((r) => r.reduce((a, b) => a + b, 0)));
      const r = add('rect', { x: l + k * cw + 1, y: d * ch + 1, width: cw - 2, height: ch - 2, rx: 2, fill: 'var(--series-1)', 'fill-opacity': (0.06 + 0.94 * (v / mx)).toFixed(3) });
      r.addEventListener('mousemove', (ev) => tip(`<div class="tk">${DOW[d]}${hasTime ? ` ${String(k).padStart(2, '0')}:00–${String(k + 1).padStart(2, '0')}:00` : ''}</div><b>${fmtInt(v)}</b> records`, ev));
      r.addEventListener('mouseleave', () => tip(null));
    }
  }
  if (hasTime) for (let k = 0; k < 24; k += 3) { const t = add('text', { x: l + k * cw + cw / 2, y: 7 * ch + 15, 'text-anchor': 'middle', class: 'vlabel' }); t.textContent = String(k).padStart(2, '0'); }
}

// ================================================================== EXPLORE: chart builder
function renderExplore(body) {
  const R = st.R, E = st.explore, dc = dateCol();
  const groups = [...(dc ? [['@month', `month of ${dc.name}`], ['@year', `year of ${dc.name}`], ['@dow', `weekday of ${dc.name}`], ['@hour', `hour of ${dc.name}`]] : []),
    ...R.cols.filter((c) => ['Text', 'Number', 'Checkbox'].includes(c.type)).map((c) => [c.field, c.name])];
  const nums = R.cols.filter((c) => c.type === 'Number');
  body.innerHTML = '';
  const bar = h(`<div class="controls"><span>group by</span><select id="xg">${groups.map(([v, l]) => `<option value="${v}" ${v === E.group ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
    <span>measure</span><select id="xm"><option value="count">count of rows</option>${nums.length ? '<option value="sum">sum of</option><option value="avg">average of</option><option value="max">max of</option>' : ''}</select>
    <select id="xf" ${E.measure === 'count' ? 'hidden' : ''}>${nums.map((c) => `<option value="${c.field}" ${c.field === E.mfield ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
    <span>split by</span><select id="xs"><option value="">(none)</option>${R.cats.map((c) => `<option value="${c.field}" ${c.field === E.split ? 'selected' : ''}>${esc(c.name)} (top 3)</option>`).join('')}</select>
    <button class="btn primary" id="xr">run</button></div>`);
  body.appendChild(bar);
  $('#xm', bar).value = E.measure;
  $('#xm', bar).onchange = (e) => { E.measure = e.target.value; $('#xf', bar).hidden = E.measure === 'count'; };
  const out = h('<div class="pad"><div id="xc"></div><div class="label" id="xl" hidden></div><div style="margin-top:14px" id="xt"></div></div>');
  body.appendChild(out);
  const run = () => { E.group = $('#xg', bar).value; E.mfield = $('#xf', bar).value; E.split = $('#xs', bar).value || null; runExplore(out); };
  $('#xr', bar).onclick = run;
  ['#xg', '#xs', '#xf'].forEach((s) => $(s, bar).addEventListener('change', run)); $('#xm', bar).addEventListener('change', run);
  run();
}
async function runExplore(out) {
  const E = st.explore, dc = dateCol(), where = W();
  const gexpr = { '@month': `date_trunc_ym(${dc?.field})`, '@year': `date_trunc_y(${dc?.field})`, '@dow': `date_extract_dow(${dc?.field})`, '@hour': `date_extract_hh(${dc?.field})` }[E.group] || E.group;
  const isTime = E.group === '@month' || E.group === '@year', isOrd = E.group === '@dow' || E.group === '@hour';
  const mexpr = E.measure === 'count' ? 'count(*)' : `${E.measure}(${E.mfield})`;
  const mlabel = E.measure === 'count' ? 'rows' : `${E.measure} of ${colByField(E.mfield)?.name}`;
  const gname = E.group.startsWith('@') ? { '@month': 'month', '@year': 'year', '@dow': 'weekday', '@hour': 'hour' }[E.group] : colByField(E.group)?.name;
  $('#xc', out).innerHTML = '<div class="skel"></div>'; $('#xt', out).innerHTML = '';
  try {
    let splitVals = null;
    if (E.split) {
      const t = await api({ select: `${E.split} as k, count(*) as n`, where, group: E.split, order: 'n DESC', limit: 3 });
      splitVals = t.map((r) => r.k).filter((k) => k != null);
    }
    const p = { select: `${gexpr} as g, ${mexpr} as v` + (E.split ? `, ${E.split} as s` : ''), where: and(where, E.split ? `${E.split} in (${splitVals.map((v) => (colByField(E.split).type === 'Number' ? Number(v) : q(v))).join(',')})` : '', isTime || isOrd ? `${dc.field} IS NOT NULL` : ''),
      group: 'g' + (E.split ? ', s' : ''), order: isTime || isOrd ? 'g' : 'v DESC', limit: isTime || isOrd ? 5000 : (E.split ? 75 : 25) };
    const rows = await api(p);
    const host = $('#xc', out);
    const series = (E.split ? splitVals : [null]).map((sv, i) => ({ name: sv == null ? mlabel : String(sv), color: S[i], rows: rows.filter((r) => !E.split || String(r.s) === String(sv)) }));
    if (isTime) {
      lineChart(host, { series: series.map((s) => ({ name: s.name, color: s.color, points: s.rows.map((r) => [+toDate(r.g), +r.v]).filter((x) => x[0]), noDots: s.rows.length > 40 })), xFmt: E.group === '@year' ? (d) => String(d.getUTCFullYear()) : fmtMonth, yTitle: mlabel });
    } else if (isOrd) {
      const n = E.group === '@dow' ? 7 : 24, labels = E.group === '@dow' ? DOW : Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
      columns(host, { labels, series: series.map((s) => ({ name: s.name, color: s.color, values: Array.from({ length: n }, (_, i) => { const r = s.rows.find((x) => +x.g === i); return r ? +r.v : 0; }) })), yTitle: mlabel, xTitle: gname });
    } else if (!E.split) {
      hbar(host, { rows: rows.map((r) => ({ label: r.g == null ? '(empty)' : String(r.g), value: +r.v, onClick: () => drill(E.group, r.g ?? null) })), valueFmt: fmt, color: S[0], labelWidth: 230 });
    } else {
      const cats = [...new Set(rows.map((r) => r.g))].slice(0, 20);
      columns(host, { labels: cats.map((c) => (c == null ? '(empty)' : String(c).slice(0, 10))), series: series.map((s) => ({ name: s.name, color: s.color, values: cats.map((c) => { const r = s.rows.find((x) => x.g === c); return r ? +r.v : 0; }) })), yTitle: mlabel, height: 260,
        tipFn: (i) => `<div class="tk">${esc(cats[i] ?? '(empty)')}</div>` + series.map((s) => { const r = s.rows.find((x) => x.g === cats[i]); return `<span class="sw" style="background:${s.color}"></span>${esc(s.name)}: <b>${fmt(r ? +r.v : 0)}</b>`; }).join('<br>') });
    }
    const L = $('#xl', out); L.hidden = false;
    L.innerHTML = `<b>What this shows:</b> ${esc(mlabel)} for each ${esc(gname)}${E.split ? `, split into the 3 most common values of ${esc(colByField(E.split).name)}` : ''}${where ? `, for rows where ${esc(where)}` : ''}. ${!isTime && !isOrd && !E.split ? 'Showing the 25 largest groups; click a bar to filter by it. ' : ''}${qlink(p)} · <a class="qlink" target="_blank" rel="noopener" href="${esc(resourceUrl(CITIES[st.city].domain, st.ds.id, p, 'csv'))}">download CSV ↗</a>`;
    $('#xt', out).innerHTML = `<div class="tablewrap"><table class="t"><thead><tr><th>${esc(gname)}</th>${E.split ? `<th>${esc(colByField(E.split).name)}</th>` : ''}<th class="r">${esc(mlabel)}</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(isTime ? String(r.g).slice(0, E.group === '@year' ? 4 : 7) : r.g ?? '(empty)')}</td>${E.split ? `<td>${esc(r.s)}</td>` : ''}<td class="r">${fmt(+r.v, Number.isInteger(+r.v) ? 0 : 2)}</td></tr>`).join('')}</tbody></table></div>`;
  } catch (e) { $('#xc', out).innerHTML = errBox(e); }
}

// ================================================================== MAP
async function renderMapTab(body) {
  const R = st.R, dc = dateCol(), where = W(), city = CITIES[st.city];
  body.innerHTML = '<div class="pad"><div id="mp" class="map"><div class="skel" style="height:100%"></div></div><div class="label" id="mpl" hidden></div></div>';
  if (!R.geo && !(R.lat && R.lon)) { $('#mp', body).outerHTML = '<div class="empty">This dataset has no point location column (Point / Location, or latitude + longitude), so it cannot be mapped point by point. Try Explore → group by a ward, district or community-area column.</div>'; return; }
  const sel = R.geo ? R.geo.field : `${R.lat.field}, ${R.lon.field}`;
  const p = { select: sel, where: and(where, R.geo ? `${R.geo.field} IS NOT NULL` : `${R.lat.field} IS NOT NULL`), order: dc ? `${dc.field} DESC` : null, limit: 20000 };
  try {
    const rows = await api(p);
    let pts = rows.map((r) => (R.geo ? (r[R.geo.field]?.coordinates || (r[R.geo.field]?.longitude ? [+r[R.geo.field].longitude, +r[R.geo.field].latitude] : null)) : [+r[R.lon.field], +r[R.lat.field]])).filter((x) => x && isFinite(x[0]) && isFinite(x[1]));
    const [b0, b1, b2, b3] = city.bounds, pad = 0.25;
    const inBox = pts.filter(([x, y]) => x > b0 - pad && x < b2 + pad && y > b1 - pad && y < b3 + pad);
    const dropped = pts.length - inBox.length; pts = inBox;
    let base = null;
    if (st.city === 'chi') { try { st.streets ||= JSON.parse(await new Response((await fetch('data/streets.json.gz')).body.pipeThrough(new DecompressionStream('gzip'))).text()); base = { kind: 'lines', paths: st.streets.features.map((f) => f.geometry.coordinates), color: '#1c222b', width: 0.6 }; } catch {} }
    mapView($('#mp', body), { bounds: city.bounds, layers: [base, { kind: 'points', pts, color: '#d28e05', r: pts.length > 8000 ? 1.4 : 2.2, alpha: pts.length > 8000 ? 0.45 : 0.8 }].filter(Boolean),
      legendHtml: `<b style="color:var(--text-primary)">${fmtInt(pts.length)}</b> ${dc ? 'most recent' : ''} records<br>scroll to zoom · drag to pan` });
    const L = $('#mpl', body); L.hidden = false;
    L.innerHTML = `<b>What this shows:</b> one dot per record, ${dc ? `the ${fmtInt(rows.length)} most recent by "${esc(dc.name)}"` : `the first ${fmtInt(rows.length)} rows the portal returns (no date column to order by)`}${where ? ', within the filters' : ''}. Bright clusters are where records concentrate. ${dropped ? `${fmtInt(dropped)} points outside the ${city.name} area (bad or zero coordinates) are hidden. ` : ''}Add a filter to map one category. ${qlink(p)}`;
  } catch (e) { $('#mp', body).innerHTML = errBox(e); }
}

// ================================================================== COLUMNS
function renderColumns(body) {
  const R = st.R, role = (c) => (c === R.date ? 'time axis' : R.cats.includes(c) ? 'category' : R.measures.includes(c) ? 'measure' : c === R.geo || c === R.lat || c === R.lon ? 'location' : '');
  body.innerHTML = `<div class="pad"><p class="dim" style="margin-top:0">Click a column for its profile: how often it is filled, and its top values or range.</p><div class="tablewrap" style="max-height:none"><table class="t"><thead><tr><th>column</th><th>field</th><th>type</th><th>role</th><th>profile</th></tr></thead><tbody>${R.cols.map((c, i) => `<tr data-i="${i}" style="cursor:pointer"><td>${esc(c.name)}</td><td class="faint">${esc(c.field)}</td><td><span class="type ${esc(c.type.split(' ')[0])}">${esc(c.type)}</span></td><td class="dim">${role(c)}</td><td class="dim" id="cp${i}">click</td></tr>`).join('')}</tbody></table></div></div>`;
  body.querySelectorAll('tr[data-i]').forEach((tr) => tr.onclick = async () => {
    const c = R.cols[+tr.dataset.i], cell = $(`#cp${tr.dataset.i}`, body); cell.innerHTML = '<span class="spin"></span>';
    try {
      const where = W();
      const [cnt] = await api({ select: `count(*) as n, count(${c.field}) as f`, where });
      let extra = '';
      if (['Number', 'Calendar date', 'Date'].includes(c.type)) { const [r] = await api({ select: `min(${c.field}) as lo, max(${c.field}) as hi`, where }); extra = `range ${esc(String(r.lo ?? '–').slice(0, 19))} → ${esc(String(r.hi ?? '–').slice(0, 19))}`; }
      if (['Text', 'Checkbox'].includes(c.type) || R.cats.includes(c)) { const r = await api({ select: `${c.field} as k, count(*) as n`, where, group: c.field, order: 'n DESC', limit: 5 }); extra += ' top: ' + r.map((x) => `${esc(String(x.k ?? '(empty)').slice(0, 28))} (${share(+x.n / +cnt.n, 0)})`).join(', '); }
      cell.innerHTML = `filled ${share(+cnt.f / +cnt.n)} · ${extra}`;
    } catch (e) { cell.textContent = e.message; }
  });
}

// ================================================================== ROWS
async function renderRows(body) {
  const R = st.R, dc = dateCol(), cols = R.cols.filter((c) => !['MultiPolygon', 'Polygon', 'MultiLine', 'Line', 'MultiPoint'].includes(c.type)).slice(0, 30);
  body.innerHTML = '<div class="pad"><div class="skel"></div></div>';
  const p = { select: cols.map((c) => c.field).join(', '), where: W(), order: dc ? `${dc.field} DESC` : null, limit: 200 };
  try {
    const rows = await api(p);
    const show = (v) => (v == null ? '' : typeof v === 'object' ? (v.coordinates ? v.coordinates.map((x) => (+x).toFixed(4)).join(', ') : JSON.stringify(v)) : String(v).replace(/T00:00:00\.000$/, ''));
    body.innerHTML = `<div class="pad"><p class="dim" style="margin-top:0">${rows.length} rows${dc ? `, newest first by "${esc(dc.name)}"` : ''}${R.cols.length > cols.length ? ` · first ${cols.length} of ${R.cols.length} columns` : ''}. ${qlink(p)}</p><div class="tablewrap" style="max-height:640px"><table class="t"><thead><tr>${cols.map((c) => `<th class="${c.type === 'Number' ? 'r' : ''}">${esc(c.name)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td class="${c.type === 'Number' ? 'r' : ''}" title="${esc(show(r[c.field]))}">${esc(show(r[c.field]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`;
  } catch (e) { body.innerHTML = errBox(e); }
}

boot();
