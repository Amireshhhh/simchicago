// Lab: what is not validated or is simulated. The simulation runs as it is (its own page, loaded only here,
// so three.js is never requested outside the Lab); its validation checks are read from reports/validation.json.
// The exploratory CTA findings (simchi.findings.cta) sit under the "not validated" banner.
import { esc, badgeHtml, LAB_LABEL, problems } from './receipts.js';
import { line, table, full } from './charts.js';

const BANNER = (status) => `<div class="banner" role="note"><b>Not validated.</b> ${esc(String(status || '').replace(/^not validated:\s*/i, ''))}</div>`;

export async function render(host, ctx, st) {
  const view = st.view || 'overview';
  host.innerHTML = `<div class="space-head"><h1>Lab</h1><nav class="tabs" aria-label="Lab view">
    ${[['overview', 'Exploratory CTA findings'], ['gaps', 'Route gaps'], ['sim', 'Simulation']].map(([k, n]) => `<button data-v="${k}" aria-pressed="${k === view}">${n}</button>`).join('')}</nav></div><div id="lb"></div>`;
  host.querySelectorAll('[data-v]').forEach((b) => (b.onclick = () => ctx.go({ city: st.city, space: 'lab', view: b.dataset.v, route: b.dataset.v === 'gaps' ? st.route || '66' : undefined, days: b.dataset.v === 'gaps' ? st.days || '30' : undefined })));
  const lb = host.querySelector('#lb');
  if (view === 'sim') return sim(lb, ctx);
  let x;
  try { x = await ctx.load('lab/cta_exploratory.json'); }
  catch (e) { lb.innerHTML = `<div class="empty"><b>No exploratory build in this deployment</b>${esc(e.message)}; it is written by python -m simchi.findings.cta.</div>`; return; }
  const bad = problems({ badge: x.badge, title: x.status, receipt: { source: 'pinned', file: 'build/lab/cta_exploratory.json', sha256: 'archive manifest', title: 'CTA exploratory', module: 'simchi.findings.cta', commit: x.commit } }, { isPublic: false });
  if (bad.length) { lb.innerHTML = `<div class="empty"><b>Withheld</b>${esc(bad.join('; '))}</div>`; return; }
  if (view === 'gaps') return gaps(lb, ctx, x, st);
  overview(lb, x, ctx);
}

function scalars(o, prefix = '') {
  const out = [];
  for (const [k, v] of Object.entries(o || {})) {
    if (['receipt', 'cells', 'routes', 'rows', 'by_hour', 'fields', 'dates'].includes(k)) continue;
    if (v != null && typeof v === 'object' && !Array.isArray(v)) out.push(...scalars(v, `${prefix}${k}.`));
    else if (Array.isArray(v)) { if (v.length <= 6 && v.every((q) => typeof q !== 'object')) out.push([prefix + k, v.join(', ')]); }
    else out.push([prefix + k, v]);
  }
  return out;
}

/* receipt of one Lab card: its module and commit, and every input file with its sha256 (archive files from the
   history-* release manifest, mirrors from their pins; repository files are named at the build commit) */
export async function labReceipt(x, r = {}, title = '') {
  const also = [];
  for (const i of r.inputs || []) {
    if (x.archive?.[i]) for (const f of x.archive[i]) also.push({ label: `archive ${i}`, file: f.name, sha256: f.sha256 });
    else if (x.mirrors?.[i]) also.push({ label: 'mirror', file: i, sha256: x.mirrors[i] });
    else also.push({ label: 'repository file', file: `${i} at commit ${String(r.commit || x.commit).slice(0, 12)}` });
  }
  const days = also.map((a) => (/(\d{4}-\d{2}-\d{2})/.exec(a.label.startsWith('archive') ? a.file : '') || [])[1]).filter(Boolean).sort();
  const hashed = also.filter((a) => a.sha256).map((a) => a.sha256).join('');
  const sha256 = hashed ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(hashed)))].map((b) => b.toString(16).padStart(2, '0')).join('') : undefined;
  return { source: 'pinned', title, file: 'lab/cta_exploratory.json; sha256 over the input hashes listed below, in order', sha256, data_as_of: days.length ? `archive days ${days[0]} to ${days.at(-1)}` : undefined, also, module: r.module || 'simchi.findings.cta', commit: r.commit || x.commit };
}

function overview(lb, x, ctx) {
  const blocks = [['slowdown', 'Bus slowdown on street segments'], ['excess_wait', 'Weekday bus excess wait'], ['trains', "'L' waits by line and hour"],
    ['crash_overlap', 'Bus slowdown and serious crashes, 500 m cells'], ['ridership_check', 'Excess wait and ridership change'], ['route_gaps', 'Bus headway gaps per route and date']];
  lb.innerHTML = BANNER(x.status) + `<p class="units">Built ${esc(x.generated_utc)} from ${Object.values(x.archive || {}).reduce((a, f) => a + f.length, 0)} archive files, commit ${esc(String(x.commit).slice(0, 12))}. Every figure below is printed as computed; none is a finding.</p><div class="cards" id="lc"></div>`;
  const box = lb.querySelector('#lc');
  for (const [k, name] of blocks) {
    const b = x[k];
    if (!b) continue;
    const c = document.createElement('article');
    c.className = 'card';
    c.innerHTML = `<div class="meta">${badgeHtml('Exploratory')}<span>${esc(b.receipt?.module || '')}</span></div><h3>${esc(name)}</h3><div class="t"></div>
      <div class="units">inputs: ${esc((b.receipt?.inputs || []).join(', '))}</div><div><button data-a="rc">receipt</button></div>`;
    table(c.querySelector('.t'), ['figure', 'value'], scalars(b).slice(0, 18));
    c.querySelector('[data-a=rc]').onclick = async () => ctx.receipt({ title: name, badge: 'Exploratory', receipt: await labReceipt(x, b.receipt, name) });
    box.append(c);
  }
}

function gaps(lb, ctx, x, st) {
  const g = x.route_gaps;
  if (!g) { lb.innerHTML = BANNER(x.status) + '<div class="empty"><b>This build has no route gaps block</b></div>'; return; }
  const route = String(st.route || '66').toUpperCase();
  const days = Math.max(1, Math.min(366, +st.days || 30));
  const F = Object.fromEntries(g.fields.map((f, i) => [f, i]));
  const last = g.dates[g.dates.length - 1];
  const cut = new Date(Date.parse(last + 'T00:00:00Z') - (days - 1) * 864e5).toISOString().slice(0, 10);
  const rows = g.rows.filter((r) => String(r[F.route]).toUpperCase() === route && r[F.date] >= cut);
  const routes = [...new Set(g.rows.map((r) => String(r[F.route])))].sort((a, b) => (parseInt(a) || 1e9) - (parseInt(b) || 1e9) || a.localeCompare(b));
  lb.innerHTML = BANNER(x.status) + `<div class="fform"><label for="gr">route</label><select id="gr">${routes.map((r) => `<option ${r.toUpperCase() === route ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select>
    <label for="gd">last days of the archive</label><input id="gd" type="number" min="1" max="366" value="${days}" style="width:6em"><button id="gg">show</button></div><div id="go" class="panel" style="padding:12px;margin-top:12px"></div>`;
  lb.querySelector('#gg').onclick = () => ctx.go({ city: 'chi', space: 'lab', view: 'gaps', route: lb.querySelector('#gr').value, days: lb.querySelector('#gd').value });
  const out = lb.querySelector('#go');
  if (!rows.length) { out.innerHTML = `<div class="empty"><b>No archive date for route ${esc(route)} from ${esc(cut)} to ${esc(last)}</b>${badgeHtml('Insufficient data')}</div>`; return; }
  const H = rows.reduce((a, r) => a + r[F.headways], 0), G = rows.reduce((a, r) => a + r[F.gaps], 0);
  out.innerHTML = `<h2 style="font-size:15px;margin:0">Route ${esc(route)}: ${G.toLocaleString('en-US')} of ${H.toLocaleString('en-US')} measured headways were gaps (${(100 * G / H).toFixed(1)}%), ${esc(rows[0][F.date])} to ${esc(rows[rows.length - 1][F.date])}, ${rows.length} archive dates</h2>
    <p class="units">share of headways that were gaps, per date · ${esc(g.definition)}</p><div id="gc"></div><div id="gt"></div>
    <div class="pf">${badgeHtml('Exploratory')}<span>Source: CTA Bus Tracker polling archive (stats2), ${esc(g.receipt?.module || '')}, commit ${esc(String(g.receipt?.commit || '').slice(0, 12))}</span></div>`;
  line(out.querySelector('#gc'), { x: rows.map((r) => r[F.date]), series: [{ name: 'gap share', values: rows.map((r) => r[F.gap_share]) }] }, { units: 'share of headways', format: 'pct' });
  table(out.querySelector('#gt'), ['date', 'day', 'headways', 'gaps', 'gap share'], rows.map((r) => [r[F.date], r[F.day], r[F.headways], r[F.gaps], r[F.gap_share]]));
}

async function sim(lb, ctx) {
  let v = null, f = null;
  try { v = await ctx.load('lab/validation.json'); } catch { /* shown below */ }
  try { f = await ctx.load('lab/findings.json'); } catch { /* shown below */ }
  const simTests = (f?.tested || []).filter((t) => t.domain === 'simulation model');
  const checks = v ? Object.entries(v.checks || {}) : [];
  lb.innerHTML = `<div class="banner" role="note">${badgeHtml(LAB_LABEL)} Everything in this frame is <b>simulated</b>: synthetic travellers on the CTA network, not observations.</div>
    <iframe class="simframe" title="SimChicago simulation (three.js)" src="../index.html#simulate" loading="lazy"></iframe>
    <h2 style="font-size:15px">How the simulation is checked</h2>
    ${v ? `<p class="units">reports/validation.json: ${full(v.n_agents)} synthetic agents, build seed ${full(v.build_seed)}; ${checks.filter(([, c]) => c.pass).length} of ${checks.length} checks pass.</p>
      <ul class="vlist">${checks.map(([k, c]) => `<li>${c.pass ? '<span class="badge b-pass">✓ pass</span>' : '<span class="badge b-fail">✕ fail</span>'}<span><b>${esc(k.replace(/_/g, ' '))}</b>: ${esc(c.summary || '')}</span></li>`).join('')}</ul>`
      : '<div class="empty"><b>No validation report in this deployment</b></div>'}
    <h2 style="font-size:15px">Pre-registered tests of the simulation</h2>
    ${simTests.length ? `<ul class="vlist">${simTests.map((t) => `<li>${badgeHtml(t.status === 'pass' ? 'Pre-registered pass' : 'Pre-registered fail')}<span><b>${esc(t.title)}</b>: ${esc(t.headline || '')}</span></li>`).join('')}</ul>
      <p class="units">Source: reports/findings.json (python -m simchi.findings). These are simulated results and appear only here.</p>` : '<p class="units">none in this deployment</p>'}`;
}
