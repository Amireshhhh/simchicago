// City Terminal browser checks (docs/TERMINAL_DESIGN.md 9-11). Run after `npm run build`:
//   node e2e/check.mjs [--screens] [--only=budgets|a11y|matrix|screens]
// Budgets: first useful paint < 2.5 s on DevTools "Fast 4G", 100k points median frame interval, no JS bundle
// > 400 KB gzip, three.js / the simulation bundle requested only in the Lab. Accessibility: axe-core WCAG 2.x A/AA
// in both themes. Screens: 1440x900 and 390x844, dark and light, written to docs/screens/; console errors,
// clipped text and overlapping chart labels fail the run. Results: docs/screens/checks.json. Exit 1 on any failure.
// Matrix: every space of every city loads from its URL with no console error, no missing data file, and every
// KPI, chart panel and feed card shown has a receipt button; the first receipt on each page must open.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { serve } from './serve.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const DIST = join(here, '..', 'dist');
const SCREENS = join(here, '..', '..', 'docs', 'screens');
const args = process.argv.slice(2);
const only = (args.find((a) => a.startsWith('--only=')) || '').slice(7);
const want = (k) => !only || only.split(',').includes(k);
// the preinstalled Playwright when there is one (its browser is installed with it), else the package (CI installs
// playwright@1.63.0 and its Chromium in the workflow)
import { existsSync } from 'node:fs';
const PRE = '/opt/node-tools/node_modules/playwright/index.mjs';
const pw = existsSync(PRE) ? await import(PRE) : await import('playwright');
let AxeBuilder = null;
try { AxeBuilder = (await import('@axe-core/playwright')).default; } catch { /* reported below */ }

// DevTools "Fast 4G" (front_end/core/sdk/NetworkManager.ts): 9 Mbit/s and 1.5 Mbit/s times 0.9, latency 165 ms
const FAST4G = { offline: false, latency: 60 * 2.75, downloadThroughput: (9 * 1000 * 1000) / 8 * 0.9, uploadThroughput: (1.5 * 1000 * 1000) / 8 * 0.9 };
const LIMIT = { paint_ms: 2500, bundle_gz_kb: 400, frame_ms: 1000 / 60 };
const out = { generated_utc: new Date().toISOString(), limits: LIMIT, fast4g: FAST4G, results: {}, failures: [] };
const fail = (m) => { out.failures.push(m); console.log('FAIL', m); };

const srv = await serve(DIST);
const base = `http://127.0.0.1:${srv.address().port}/terminal/`;
const browser = await pw.chromium.launch({ args: ['--enable-gpu-rasterization', '--ignore-gpu-blocklist'] });
const ALLOWED_404 = [/\/live\/latest\.json/];   // the live snapshot exists only on the deployed site (live.yml)

async function page(opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 900 }, deviceScaleFactor: opts.dpr || 1, colorScheme: opts.scheme || 'dark' });
  if (opts.theme) await ctx.addInitScript((t) => { try { localStorage.setItem('ct.theme', t); } catch { /* none */ } }, opts.theme);
  const p = await ctx.newPage();
  p._errors = []; p._requests = []; p._simErrors = [];
  // errors inside the Lab's simulation frame (the unchanged simulation app) are recorded apart, not failed
  const bucket = (frame) => (frame && frame !== p.mainFrame() ? p._simErrors : p._errors);
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) (m.location().url && !m.location().url.includes('/terminal/') ? p._simErrors : p._errors).push(m.text()); });
  p.on('pageerror', (e) => p._errors.push(`pageerror: ${e.message}`));
  p.on('request', (r) => p._requests.push(r.url()));
  p.on('response', (r) => { if (r.status() >= 400 && !ALLOWED_404.some((x) => x.test(r.url()))) bucket(r.frame()).push(`HTTP ${r.status()} ${r.url()}`); });
  return p;
}
const settle = async (p, ms = 1500) => { await p.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {}); await p.waitForTimeout(ms); };

/* ---------------- budgets ---------------- */
if (want('budgets')) {
  const meta = JSON.parse(readFileSync(join(here, '..', 'dist', 'terminal-meta.json'), 'utf8'));
  const sizes = Object.keys(meta.outputs).filter((f) => f.endsWith('.js')).map((f) => [f.replace(/^dist\//, ''), +(gzipSync(readFileSync(join(here, '..', f)), { level: 9 }).length / 1024).toFixed(1)]);
  out.results.bundles_gz_kb = Object.fromEntries(sizes);
  for (const [f, kb] of sizes) if (kb > LIMIT.bundle_gz_kb) fail(`bundle ${f} is ${kb} KB gzip (limit ${LIMIT.bundle_gz_kb})`);
  out.results.three_in_terminal_bundles = Object.keys(meta.inputs).filter((f) => /node_modules\/three\//.test(f));
  if (out.results.three_in_terminal_bundles.length) fail('three.js is bundled into the terminal');

  // first useful paint, Board, empty cache, Fast 4G
  const runs = [];
  for (let k = 0; k < 3; k++) {
    const p = await page();
    const cdp = await p.context().newCDPSession(p);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', FAST4G);
    const t0 = Date.now();
    await p.goto(base + '#/chi/board/streets', { waitUntil: 'commit' });
    await p.waitForSelector('.panel .pb svg, .panel .pb table, .panel .pb .empty', { timeout: 30000 });
    const nav = await p.evaluate(() => performance.timeOrigin);
    runs.push(Date.now() - Math.max(t0, nav));
    const firstLoadJs = p._requests.filter((u) => u.endsWith('.js')).map((u) => u.replace(base, ''));
    out.results.first_load_js = firstLoadJs;
    await p.context().close();
  }
  runs.sort((a, b) => a - b);
  out.results.first_useful_paint_ms = { runs, median: runs[1] };
  if (runs[1] >= LIMIT.paint_ms) fail(`first useful paint ${runs[1]} ms on Fast 4G (limit ${LIMIT.paint_ms})`);

  // frame rate, 100k points
  {
    const p = await page();
    await p.goto(base + 'perf.html?n=100000');
    await p.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await p.waitForTimeout(1000);
    const r = await p.evaluate(() => window.__perf(5000));
    r.median_fps = +(1000 / r.median_ms).toFixed(1);
    r.renderer = await p.evaluate(() => { const g = document.createElement('canvas').getContext('webgl2'); const e = g && g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown'; });
    out.results.frame_rate_100k = r;
    r.software_renderer = /SwiftShader|llvmpipe|Software/i.test(r.renderer);
    if (r.software_renderer) (out.not_verified ||= []).push(`100k points frame rate: this browser renders WebGL in software (${r.renderer}); measured ${r.median_fps} fps, which says nothing about a GPU`);
    else if (r.median_ms > LIMIT.frame_ms * 1.05) fail(`100k points: median frame ${r.median_ms.toFixed(1)} ms = ${r.median_fps} fps (limit 60 fps), renderer ${r.renderer}`);
    if (p._errors.length) fail(`perf harness errors: ${p._errors.join(' | ')}`);
    await p.context().close();
  }

  // three.js / simulation bundle only in the Lab
  const sim = (u) => /\/(app\.js|three[^/]*\.js)(\?|$)/.test(u.replace(base, '/')) && !u.startsWith(base);
  const per = {};
  for (const h of ['#/chi/board/streets', '#/chi/map', '#/chi/explore', '#/chi/lab', '#/chi/lab?view=sim']) {
    const p = await page();
    await p.goto(base + h);
    await settle(p, 2500);
    per[h] = p._requests.filter(sim).length;
    await p.context().close();
  }
  out.results.simulation_requests_per_view = per;
  for (const [h, n] of Object.entries(per)) if (!h.includes('view=sim') && n) fail(`simulation/three.js requested outside the Lab simulation view: ${h}`);
  if (!per['#/chi/lab?view=sim']) fail('the Lab simulation view did not load the simulation');
}

/* ---------------- accessibility ---------------- */
const VIEWS = [['board', '#/chi/board/streets'], ['board-supply', '#/nyc/board/supply'], ['feed', '#/chi/board/feed'], ['compare', '#/chi/board/streets?compare=nyc'],
  ['map', '#/chi/map'], ['explore', '#/chi/explore'], ['explore-ds', '#/chi/explore/85ca-t3if'], ['lab', '#/chi/lab'], ['lab-gaps', '#/chi/lab?view=gaps&route=66&days=30'], ['lab-sim', '#/chi/lab?view=sim'], ['sources', '#/nyc/sources']];
if (want('a11y')) {
  if (!AxeBuilder) fail('@axe-core/playwright is not installed');
  else {
    out.results.axe = {};
    for (const theme of ['dark', 'light']) for (const [name, h] of VIEWS) {
      const p = await page({ theme });
      await p.goto(base + h);
      await settle(p);
      const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).exclude('.maplibregl-canvas').exclude('iframe').analyze();
      out.results.axe[`${name}-${theme}`] = r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, sample: v.nodes[0]?.target }));
      for (const v of r.violations) fail(`axe ${name} ${theme}: ${v.id} (${v.nodes.length}) ${JSON.stringify(v.nodes[0]?.target)}`);
      await p.context().close();
    }
  }
}

/* ---------------- screens ---------------- */
async function layoutProblems(p) {
  return p.evaluate(() => {
    const probs = [];
    const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    for (const e of document.querySelectorAll('h1,h2,h3,button,.badge,.kpi .v,.kpi .l,.tabs button,label,.units,.lbl')) {
      if (!vis(e) || e.classList.contains('sr') || e.closest('.ticker') || e.closest('.drawer:not(.open)')) continue;
      const s = getComputedStyle(e);
      if ((s.overflow === 'hidden' || s.textOverflow === 'ellipsis' || s.whiteSpace === 'nowrap') && e.scrollWidth > e.clientWidth + 1) probs.push(`clipped: ${e.tagName} "${e.textContent.trim().slice(0, 40)}"`);
      const r = e.getBoundingClientRect();
      if (r.right > innerWidth + 1 && !e.closest('.pb') && !e.closest('.cat') && !e.closest('.sugg')) probs.push(`off-screen: ${e.tagName} "${e.textContent.trim().slice(0, 40)}"`);
    }
    for (const svg of document.querySelectorAll('svg.chart')) {
      const ts = [...svg.querySelectorAll('text')].filter(vis).map((t) => [t, t.getBoundingClientRect()]);
      for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) {
        const a = ts[i][1], b = ts[j][1];
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) probs.push(`overlap: "${ts[i][0].textContent}" / "${ts[j][0].textContent}"`);
      }
    }
    return [...new Set(probs)];
  });
}
/* ---------------- every space for every city; every visible number opens a receipt; URLs load the view ---------------- */
if (want('matrix')) {
  const ROUTES = ['board/streets', 'board/services', 'board/permits', 'board/transit', 'board/supply', 'board/feed', 'map', 'explore', 'lab', 'sources'];
  const BROKEN = /could not load|no data file|No sources file|No feed file|No exploratory build|is not in the .* catalog/i;
  out.results.matrix = {};
  for (const city of ['chi', 'nyc', 'la']) for (const r of ROUTES) {
    const h = `#/${city}/${r}`;
    const p = await page();
    await p.goto(base + h);
    await settle(p, r === 'map' ? 4000 : 1500);
    const res = await p.evaluate(() => {
      const space = document.querySelector('main') || document.body;
      const broken = [...document.querySelectorAll('.empty b')].map((b) => b.textContent.trim());
      const kpis = [...document.querySelectorAll('.kpi .v')];
      const panels = [...document.querySelectorAll('article.panel[data-id]')];
      const shown = panels.filter((a) => a.querySelector('svg.chart, table'));
      return {
        hash: location.hash,
        broken,
        kpis: kpis.length,
        kpis_without_receipt: kpis.filter((k) => !k.dataset.rc).map((k) => k.textContent.trim()),
        panels_with_numbers: shown.length,
        panels_without_receipt: shown.filter((a) => !a.querySelector('[data-a=rc]')).map((a) => a.dataset.id),
        cards: document.querySelectorAll('.card').length,
        cards_without_receipt: [...document.querySelectorAll('.card')].filter((c) => !c.querySelector('[data-a=rc]')).length,
        text: space.innerText.length,
      };
    });
    // open the first receipt the page offers and require a filled receipt drawer
    const rcBtn = await p.$('.kpi .v[data-rc], [data-a=rc], button[data-rc], #orc');
    res.receipt_rows = 0;
    if (rcBtn) {
      await rcBtn.click().catch(() => {});
      await p.waitForTimeout(300);
      res.receipt_rows = await p.evaluate(() => (document.querySelector('#drawer.open') ? document.querySelectorAll('#drawer dl.rc dt').length : 0));
    }
    res.console_errors = p._errors;
    out.results.matrix[h] = res;
    const tag = `matrix ${h}`;
    if (res.hash !== h) fail(`${tag}: URL became ${res.hash}`);
    for (const b of res.broken.filter((b) => BROKEN.test(b))) fail(`${tag}: ${b}`);
    for (const e of p._errors) fail(`${tag}: console ${e}`);
    if (res.kpis_without_receipt.length) fail(`${tag}: KPI without receipt: ${res.kpis_without_receipt.join(', ')}`);
    if (res.panels_without_receipt.length) fail(`${tag}: panel with numbers but no receipt: ${res.panels_without_receipt.join(', ')}`);
    if (res.cards_without_receipt) fail(`${tag}: ${res.cards_without_receipt} feed cards without receipt`);
    if (rcBtn && !res.receipt_rows) fail(`${tag}: the first receipt button opened no receipt`);
    if (res.text < 40) fail(`${tag}: space is empty`);
    await p.context().close();
  }
}
if (want('screens') || args.includes('--screens')) {
  mkdirSync(SCREENS, { recursive: true });
  out.results.screens = {};
  const SPACES = [['board', '#/chi/board/streets'], ['board', '#/nyc/board/services'], ['board', '#/la/board/permits'], ['compare', '#/chi/board/streets?compare=nyc'],
    ['feed', '#/chi/board/feed'], ['map', '#/chi/map?layer=crashes&mode=hex'], ['map', '#/nyc/map?layer=311&mode=choropleth'], ['explore', '#/chi/explore/85ca-t3if'],
    ['lab-gaps', '#/chi/lab?view=gaps&route=66&days=30'], ['lab-sim', '#/chi/lab?view=sim'], ['sources', '#/chi/sources']];
  // file names must be unique: two entries of one space and city would overwrite each other's screenshot
  const names = SPACES.map(([sp, h]) => `${sp}-${h.split('/')[1]}`);
  if (new Set(names).size !== names.length) fail(`screenshot names repeat: ${names}`);
  for (const theme of ['dark', 'light']) for (const [w, hgt] of [[1440, 900], [390, 844]]) for (const [space, h] of SPACES) {
    const city = h.split('/')[1];
    const name = `${space}-${city}-${theme}-${w}`;
    const p = await page({ theme, viewport: { width: w, height: hgt }, dpr: 2 });
    await p.goto(base + h);
    await settle(p, space === 'map' ? 4000 : 1500);
    const file = join(SCREENS, `${name}.png`);
    await p.screenshot({ path: file });
    const probs = await layoutProblems(p);
    out.results.screens[name] = { file: `docs/screens/${name}.png`, console_errors: p._errors, simulation_frame_errors: p._simErrors, layout: probs };
    for (const e of p._errors) fail(`${name}: console ${e}`);
    for (const e of probs) fail(`${name}: ${e}`);
    await p.context().close();
  }
}

await browser.close();
srv.close();
mkdirSync(SCREENS, { recursive: true });
writeFileSync(join(SCREENS, 'checks.json'), JSON.stringify(out, null, 1));
console.log(`checks: ${out.failures.length} failure(s); results in docs/screens/checks.json`);
process.exit(out.failures.length ? 1 : 0);
