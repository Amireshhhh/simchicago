// Explore space: catalog of the three portals, a dataset with typed filters and live anonymous SODA queries,
// and the precomputed Parquet tables of this build aggregated in DuckDB-WASM (loaded on demand).
import { esc, badgeHtml } from './receipts.js';
import { DOMAINS, url, run, where, kindOf, FilterError } from './soql.js';
import { line, table, monthLabel } from './charts.js';
import { CITIES } from './command.js';

const NAMES = { chi: 'Chicago', nyc: 'New York City', la: 'Los Angeles' };
const cats = {};

async function gunzipJson(u) {
  const r = await fetch(u);
  if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
  const enc = r.headers.get('content-encoding');
  if (enc && /gzip/.test(enc)) return r.json();
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf[0] !== 0x1f || buf[1] !== 0x8b) return JSON.parse(new TextDecoder().decode(buf));
  const s = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(s).text());
}
export const catalog = (ctx, city) => (cats[city] ||= gunzipJson(ctx.url(`catalog_${city}.json.gz`)));
const pins = (ctx) => ctx.load('catalog_pins.json');

/* receipt of a city's catalog list: the portal's catalog API, when it was read, the pinned file and its sha256;
   the freshness words (fresh, late, overdue, static) are computed by simchi.portal.catalog from each dataset's
   declared update period */
export function catalogReceipt(c, pin = {}) {
  return {
    title: `${c.portal} catalog: ${Number(c.datasets.length).toLocaleString('en-US')} datasets`,
    badge: 'Measured',
    receipt: { source: 'pinned', title: `${c.portal} catalog`, query: c.source, data_as_of: `catalog read ${c.fetched_utc}`,
      file: pin.file || `catalog_${c.city}.json.gz`, sha256: pin.sha256, module: 'simchi.portal.catalog (status: fresh, late, overdue, static)', commit: pin.commit || 'not recorded in this build' },
  };
}

export function search(datasets, q) {
  const w = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const scored = [];
  for (const d of datasets) {
    const name = (d.name || '').toLowerCase(), hay = `${name} ${(d.category || '').toLowerCase()} ${(d.description || '').toLowerCase()} ${d.id}`;
    if (!w.every((x) => hay.includes(x))) continue;
    scored.push([w.reduce((a, x) => a + (name.includes(x) ? 2 : 0), 0) + Math.log10(1 + (d.views_month || 0)) / 10, d]);
  }
  return scored.sort((a, b) => b[0] - a[0]).map((x) => x[1]);
}

export async function render(host, ctx, st) {
  host.innerHTML = `<div class="space-head"><h1>Explore</h1><span class="sub">every dataset of the three portals; live queries are anonymous (SODA 2.x), no token in the browser</span></div>
    <div class="ex"><aside class="cat" aria-label="Catalog"><label class="sr" for="q">Search datasets</label><input id="q" placeholder="search ${esc(NAMES[st.city])}, or all three with ds search" value="${esc(st.q || '')}">
    <div class="units" id="qn" style="padding:0 8px 6px"></div><ul id="ql"></ul></aside><section id="dv" aria-live="polite"></section></div>`;
  const qi = host.querySelector('#q'), ql = host.querySelector('#ql'), qn = host.querySelector('#qn');
  const all = st.q != null && st.q !== '';
  const cities = all ? CITIES : [st.city];
  let lists;
  try { lists = await Promise.all(cities.map(async (c) => (await catalog(ctx, c)).datasets.map((d) => ({ ...d, city: c })))); }
  catch (e) { qn.textContent = `catalog not available: ${e.message}`; ctx.status(e.message, true); return; }
  const ds = lists.flat();
  const draw = () => {
    const res = qi.value.trim() ? search(ds, qi.value) : [...ds].sort((a, b) => (b.views_month || 0) - (a.views_month || 0));
    qn.innerHTML = `${res.length.toLocaleString('en-US')} of ${ds.length.toLocaleString('en-US')} datasets${all ? ' (three cities)' : ''} ${cities.map((c) => `<button data-rc="${c}" aria-label="receipt of the ${esc(NAMES[c])} catalog">receipt${all ? ' ' + c.toUpperCase() : ''}</button>`).join(' ')}`;
    qn.querySelectorAll('[data-rc]').forEach((b) => (b.onclick = async () => ctx.receipt(catalogReceipt(await catalog(ctx, b.dataset.rc), (await pins(ctx))[b.dataset.rc]))));
    ql.innerHTML = res.slice(0, 200).map((d) => `<li><button data-c="${d.city}" data-id="${esc(d.id)}"><span class="nm">${esc(d.name)}</span>
      <span class="mt">${d.city.toUpperCase()} · <code>${esc(d.id)}</code> · ${esc(d.category || 'no category')} · ${esc(d.status || '')}</span></button></li>`).join('');
    ql.querySelectorAll('button').forEach((b) => (b.onclick = () => ctx.go({ city: b.dataset.c, space: 'explore', ds: b.dataset.id })));
  };
  qi.addEventListener('input', draw);
  draw();
  const dv = host.querySelector('#dv');
  if (st.ds) {
    const d = ds.find((x) => x.id === st.ds && x.city === st.city) || (await catalog(ctx, st.city)).datasets.find((x) => x.id === st.ds);
    if (d) dataset(dv, ctx, st.city, d); else dv.innerHTML = `<div class="empty"><b>${esc(st.ds)} is not in the ${esc(NAMES[st.city])} catalog of this build</b>Use ds search to find it.</div>`;
  } else precomputed(dv, ctx, st.city);
}

/* ---------- one dataset ---------- */
function dataset(host, ctx, city, d) {
  const cols = d.columns || [];
  const dateCols = cols.filter((c) => kindOf(c.type) === 'date');
  const filters = [];
  host.innerHTML = `<div class="panel" style="padding:12px">
    <h2 style="font-size:18px;margin:0">${esc(d.name)}</h2>
    <div class="units"><code>${esc(d.id)}</code> · ${esc(DOMAINS[city])} · ${esc(d.owner || '')} · updated ${esc((d.updated || '').slice(0, 10))} · declared: ${esc(d.declared || 'no schedule')} · status ${esc(d.status || '')}
      · <a href="https://${DOMAINS[city]}/d/${esc(d.id)}" target="_blank" rel="noopener">portal page</a></div>
    <p style="max-width:80ch">${esc(plainText(d.description || 'The portal gives no description.').slice(0, 600))}</p>
    <h3 style="font-size:15px">Filters</h3><div class="chips" id="chips"></div>
    <form class="fform" id="ff"><label class="sr" for="ffc">column</label><select id="ffc">${cols.map((c) => `<option value="${esc(c.field)}">${esc(c.field)} (${esc(c.type)})</option>`).join('')}</select>
      <label class="sr" for="ffo">operator</label><select id="ffo"></select><label class="sr" for="ffv">value</label><input id="ffv" placeholder="value"><button>add filter</button><span class="ferr" id="fe" role="alert"></span></form>
    <div class="fform" style="margin-top:8px"><label for="dc">count by month of</label><select id="dc">${dateCols.map((c) => `<option>${esc(c.field)}</option>`).join('') || '<option value="">(no date column)</option>'}</select>
      <button id="go">run query</button></div>
    <div id="out" style="margin-top:12px"></div>
    <details style="margin-top:12px"><summary>${cols.length} columns</summary><table class="t"><thead><tr><th>field</th><th>type</th><th>name</th></tr></thead><tbody>
      ${cols.map((c) => `<tr><td><code>${esc(c.field)}</code></td><td>${esc(c.type)}</td><td>${esc(c.name)}</td></tr>`).join('')}</tbody></table></details></div>`;
  const ffc = host.querySelector('#ffc'), ffo = host.querySelector('#ffo'), fe = host.querySelector('#fe');
  const ops = () => {
    const c = cols.find((x) => x.field === ffc.value);
    const k = kindOf(c?.type);
    ffo.innerHTML = (k === 'text' ? ['=', '!=', 'contains', 'null', 'not null'] : k === 'bool' ? ['=', '!='] : ['=', '!=', '>', '>=', '<', '<=', 'null', 'not null']).map((o) => `<option>${o}</option>`).join('');
    host.querySelector('#ffv').type = k === 'date' ? 'date' : k === 'number' ? 'text' : 'text';
    host.querySelector('#ffv').inputMode = k === 'number' ? 'decimal' : 'text';
  };
  ffc.onchange = ops; ops();
  const chips = () => {
    host.querySelector('#chips').innerHTML = filters.map((f, i) => `<span class="chip"><code>${esc(f.field)} ${esc(f.op)} ${esc(f.value ?? '')}</code><button data-i="${i}" aria-label="remove filter">✕</button></span>`).join('') || '<span class="units">none</span>';
    host.querySelectorAll('#chips button').forEach((b) => (b.onclick = () => { filters.splice(+b.dataset.i, 1); chips(); }));
  };
  chips();
  host.querySelector('#ff').onsubmit = (e) => {
    e.preventDefault();
    const c = cols.find((x) => x.field === ffc.value);
    const f = { field: c.field, type: c.type, op: ffo.value, value: host.querySelector('#ffv').value };
    try { where([f]); filters.push(f); fe.textContent = ''; chips(); } catch (err) { if (err instanceof FilterError) fe.textContent = err.message; else throw err; }
  };
  host.querySelector('#go').onclick = () => query(host.querySelector('#out'), ctx, city, d, filters, host.querySelector('#dc').value);
}

async function query(out, ctx, city, d, filters, dc) {
  let w;
  try { w = where(filters); } catch (e) { out.innerHTML = `<p class="ferr">${esc(e.message)}</p>`; return; }
  out.innerHTML = '<p class="units">querying the portal</p>';
  const t0 = performance.now();
  try {
    const qCount = url(city, d.id, { $select: 'count(*) AS n', $where: w });
    const qRows = url(city, d.id, { $where: w, $limit: 50, $order: ':id' });
    const qMon = dc ? url(city, d.id, { $select: `date_trunc_ym(${dc}) AS m, count(*) AS n`, $where: w ? `${w} AND ${dc} IS NOT NULL` : `${dc} IS NOT NULL`, $group: 'm', $order: 'm' }) : null;
    const [cnt, rows, mon] = await Promise.all([run(qCount), run(qRows), qMon ? run(qMon) : null]);
    const fetched = new Date().toISOString().slice(0, 19) + 'Z';
    const n = +cnt[0]?.n || 0;
    out.innerHTML = `<p><b class="num">${n.toLocaleString('en-US')}</b> rows match ${filters.length ? 'the filters' : '(no filter)'} · ${badgeHtml('Measured')} · fetched ${fetched} in ${Math.round(performance.now() - t0)} ms</p><div id="mc"></div><div id="rt" style="max-height:360px;overflow:auto"></div>
      <details><summary>queries (receipt)</summary><ul>${[qCount, qMon, qRows].filter(Boolean).map((u) => `<li><code style="overflow-wrap:anywhere">${esc(decodeURIComponent(u))}</code></li>`).join('')}</ul></details>`;
    if (mon && mon.length) {
      const x = mon.map((r) => String(r.m).slice(0, 7)), v = mon.map((r) => +r.n);
      const mc = out.querySelector('#mc');
      mc.innerHTML = `<h3 style="font-size:15px;margin:8px 0 0">Rows per month of ${esc(dc)}: most in ${esc(monthLabel(x[v.indexOf(Math.max(...v))]))} (${Math.max(...v).toLocaleString('en-US')})</h3><p class="units">rows per month · source ${esc(d.name)} (${esc(DOMAINS[city])}, ${esc(d.id)})</p>`;
      line(mc, { x, series: [{ name: 'rows', values: v }] }, { units: 'rows per month' });
    }
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => !k.startsWith(':@')).slice(0, 14);
    table(out.querySelector('#rt'), keys, rows.map((r) => keys.map((k) => (typeof r[k] === 'object' && r[k] ? JSON.stringify(r[k]).slice(0, 60) : r[k]))));
    ctx.status(`${d.id}: ${n.toLocaleString('en-US')} rows`);
  } catch (e) {
    out.innerHTML = `<p class="ferr">${esc(e.message)}</p>`;
    ctx.status(`${d.id}: ${e.message}`, true);
  }
}

/* ---------- precomputed tables through DuckDB-WASM ---------- */
let duck;
async function db(ctx) {
  if (!duck) duck = (async () => {
    const m = await import('@duckdb/duckdb-wasm');
    const base = new URL('duckdb/', location.href).href;
    const bundle = await m.selectBundle({
      mvp: { mainModule: base + 'duckdb-mvp.wasm', mainWorker: base + 'duckdb-browser-mvp.worker.js' },
      eh: { mainModule: base + 'duckdb-eh.wasm', mainWorker: base + 'duckdb-browser-eh.worker.js' },
    });
    const worker = new Worker(bundle.mainWorker);
    const inst = new m.AsyncDuckDB(new m.VoidLogger(), worker);
    await inst.instantiate(bundle.mainModule);
    return inst;
  })();
  return duck;
}

function precomputed(host, ctx, city) {
  const m = ctx.index?.cities?.[city]?.map || {};
  // Parquet schemas: simchi/terminal/maplayers.py module docstring
  const SCHEMA = { crashes_points: ['month', 'serious'], areas: ['type', 'area', 'month'] };
  const tabs = Object.entries(m).map(([k, v]) => [k, { ...v, parquet: [v?.points, v?.file].find((f) => /\.parquet$/.test(f || '')) }])
    .filter(([, v]) => v.parquet).map(([k, v]) => [k, { ...v, columns: v.parquet.endsWith('crashes_points.parquet') ? SCHEMA.crashes_points : SCHEMA.areas }]);
  const mm = Object.fromEntries(tabs);
  host.innerHTML = `<div class="panel" style="padding:12px"><h2 style="font-size:18px;margin:0">Precomputed tables, ${esc(NAMES[city])}</h2>
    <p class="units">Parquet files written by the build (simchi.terminal), aggregated here in DuckDB-WASM. Pick a dataset on the left for live queries instead.</p>
    ${tabs.length ? `<div class="fform"><label for="pt">table</label><select id="pt">${tabs.map(([k, v]) => `<option value="${esc(k)}">${esc(v.title)}</option>`).join('')}</select>
      <label for="pg">group by</label><select id="pg"></select><button id="pr">aggregate</button></div><div id="po" style="margin-top:12px"></div>`
      : '<div class="empty"><b>No precomputed table in this build for this city</b>The map build writes them; see the status line.</div>'}</div>`;
  if (!tabs.length) return;
  const pt = host.querySelector('#pt'), pg = host.querySelector('#pg');
  const groups = () => { const v = mm[pt.value]; pg.innerHTML = v.columns.map((c) => `<option>${esc(c)}</option>`).join(''); };
  pt.onchange = groups; groups();
  host.querySelector('#pr').onclick = async () => {
    const v = mm[pt.value], out = host.querySelector('#po');
    out.innerHTML = '<p class="units">loading DuckDB-WASM and the table</p>';
    try {
      const inst = await db(ctx);
      const buf = new Uint8Array(await (await fetch(ctx.url(v.parquet))).arrayBuffer());
      const fname = v.parquet.replace(/\W/g, '_') + '.parquet';
      await inst.registerFileBuffer(fname, buf);
      const conn = await inst.connect();
      const g = pg.value;
      if (!/^[a-z_]+$/.test(g)) throw new Error('bad column');
      const measure = v.parquet.endsWith('_areas.parquet') ? 'sum(n)' : 'count(*)';
      const res = await conn.query(`SELECT "${g}" AS k, ${measure}::BIGINT AS n FROM read_parquet('${fname}') GROUP BY 1 ORDER BY 2 DESC LIMIT 40`);
      await conn.close();
      const rows = res.toArray().map((r) => [String(r.k), Number(r.n)]);
      out.innerHTML = `<p>${esc(v.title)} grouped by <code>${esc(g)}</code> · ${badgeHtml('Measured')}</p>`;
      table(out, [g, 'count'], rows);
      ctx.status(`DuckDB: ${rows.length} groups`);
    } catch (e) { out.innerHTML = `<p class="ferr">${esc(e.message)}</p>`; ctx.status(e.message, true); }
  };
}

/** Portal descriptions may carry HTML: shown as plain text (tags dropped, common entities decoded), then escaped. */
export function plainText(s) {
  const ent = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };
  return String(s).replace(/<[^>]*>/g, ' ').replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, e) => ent[e]).replace(/\s+/g, ' ').trim();
}
