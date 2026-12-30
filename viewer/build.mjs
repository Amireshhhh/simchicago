import { build } from 'esbuild';
import { cpSync, mkdirSync, existsSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { copyTree, symlinks } from './copytree.mjs';

mkdirSync('dist/data', { recursive: true });
await build({ entryPoints: ['src/main.js'], bundle: true, format: 'esm', target: 'es2022', minify: true, outfile: 'dist/app.js', logLevel: 'info' });
// 2D map: its own bundle, loaded only when the Map mode opens; MapLibre's worker and CSS next to it
await build({ entryPoints: ['src/mapview.js'], bundle: true, format: 'esm', target: 'es2022', minify: true, outfile: 'dist/map.js', logLevel: 'info' });
cpSync('node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs', 'dist/maplibre-gl-worker.mjs');
cpSync('node_modules/maplibre-gl/dist/maplibre-gl.css', 'dist/maplibre-gl.css');
cpSync('index.html', 'dist/index.html');
cpSync('app.css', 'dist/app.css');
if (!existsSync('dist/data/run.json')) console.warn('dist/data/run.json missing: run `python -m simchi.cli demo`');

// Self-contained page (CSS and JS inlined; data fetched from data/run.json next to it).
const html = readFileSync('index.html', 'utf8');
const css = readFileSync('app.css', 'utf8').replace(/:root \{/, ':root {\n  color-scheme: dark;');
const js = readFileSync('dist/app.js', 'utf8').replace(/<\/script/gi, '<\\/script');
const head = html.slice(html.indexOf('<head>') + 6, html.indexOf('<link rel="stylesheet"'));
const body = html.slice(html.indexOf('<body>') + 6, html.indexOf('<script type="module"'));
const page = `<!doctype html>\n<html lang="en">\n<head>${head}<style>${css}</style>\n</head>\n<body>${body}<script type="module">${js}</script>\n</body>\n</html>\n`;
writeFileSync('dist/standalone.html', page);
console.log('dist/standalone.html', (page.length / 1024).toFixed(0) + ' KB');

// City Terminal (viewer/terminal): esbuild with code splitting (Board in app.js; Map, Explore, Lab and DuckDB
// as chunks loaded on first use). Data come from the terminal build (python -m simchi.terminal build), found at
// $TERMINAL_DATA or ../build/terminal; the basemap (PMTiles, glyphs, sprites) at $TERMINAL_BASEMAP.
// Quarantined: viewer/terminal/data/chicago_findings.json (exploratory CTA findings) is never copied.
const T = 'dist/terminal';
rmSync(T, { recursive: true, force: true });
mkdirSync(`${T}/fonts`, { recursive: true });
const tb = await build({
  entryPoints: { app: 'terminal/src/main.js', perf: 'terminal/src/perf.js' }, bundle: true, splitting: true, format: 'esm', target: 'es2022', minify: true,
  outdir: T, chunkNames: 'chunks/[name]-[hash]', metafile: true, logLevel: 'warning', define: { 'process.env.NODE_ENV': '"production"' },
});
writeFileSync('dist/terminal-meta.json', JSON.stringify(tb.metafile));
cpSync('terminal/index.html', `${T}/index.html`);
cpSync('terminal/perf.html', `${T}/perf.html`);
cpSync('terminal/terminal.css', `${T}/terminal.css`);
cpSync('node_modules/maplibre-gl/dist/maplibre-gl.css', `${T}/maplibre-gl.css`);
cpSync('node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs', `${T}/maplibre-gl-worker.mjs`);
for (const [f, d] of [['@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', 'inter-latin-wght-normal.woff2'],
  ['@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2', 'ibm-plex-mono-latin-400-normal.woff2'],
  ['@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2', 'ibm-plex-mono-latin-500-normal.woff2']]) cpSync(`node_modules/${f}`, `${T}/fonts/${d}`);
mkdirSync(`${T}/duckdb`, { recursive: true });
for (const f of ['duckdb-eh.wasm', 'duckdb-mvp.wasm', 'duckdb-browser-eh.worker.js', 'duckdb-browser-mvp.worker.js']) cpSync(`node_modules/@duckdb/duckdb-wasm/dist/${f}`, `${T}/duckdb/${f}`);
const tdata = process.env.TERMINAL_DATA || '../build/terminal';
mkdirSync(`${T}/data/lab`, { recursive: true });
if (existsSync(`${tdata}/index.json`)) copyTree(tdata, `${T}/data`, (p) => !p.endsWith('build.log') && !p.endsWith('chicago_findings.json') && !/[\/]checks([\/]|$)/.test(p));
else console.warn(`terminal data missing at ${tdata}: run python -m simchi.terminal build --out ${tdata}`);
// the pinned catalogs Explore lists, with each file's sha256 and the commit it was taken from (Explore's receipt)
const catPins = {};
let siteCommit = process.env.GITHUB_SHA || '';
try { siteCommit ||= execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim(); } catch { /* not a git checkout */ }
for (const [city, src, dst] of [['chi', 'catalog.json.gz', 'catalog_chi.json.gz'], ['nyc', 'catalog_nyc.json.gz', 'catalog_nyc.json.gz'], ['la', 'catalog_la.json.gz', 'catalog_la.json.gz']])
  if (existsSync(`../data/portal/${src}`)) {
    cpSync(`../data/portal/${src}`, `${T}/data/${dst}`);
    catPins[city] = { file: `data/portal/${src}`, served: dst, sha256: createHash('sha256').update(readFileSync(`../data/portal/${src}`)).digest('hex'), commit: siteCommit };
  }
writeFileSync(`${T}/data/catalog_pins.json`, JSON.stringify(catPins, null, 1));
if (existsSync('../build/lab/cta_exploratory.json')) cpSync('../build/lab/cta_exploratory.json', `${T}/data/lab/cta_exploratory.json`);
cpSync('../reports/validation.json', `${T}/data/lab/validation.json`);
cpSync('../reports/findings.json', `${T}/data/lab/findings.json`);
const bmRoot = process.env.TERMINAL_BASEMAP;
writeFileSync(`${T}/data/basemap.json`, JSON.stringify({ available: false, reason: 'no basemap extract in this build (TERMINAL_BASEMAP not set)' }));
if (bmRoot && existsSync(bmRoot)) {
  // the newest basemap/<date>/ directory, with its manifest
  const dates = readdirSync(bmRoot).filter((d) => /^\d{8}$/.test(d)).sort();
  if (dates.length) {
    const src = `${bmRoot}/${dates[dates.length - 1]}`;
    copyTree(src, `${T}/basemap`);
    const man = JSON.parse(readFileSync(`${src}/manifest.json`, 'utf8'));
    writeFileSync(`${T}/data/basemap.json`, JSON.stringify({ available: true, date: dates[dates.length - 1], ...man }));
  }
}
const gz = Object.entries(tb.metafile.outputs).filter(([f]) => f.endsWith('.js')).map(([f]) => [f, gzipSync(readFileSync(f), { level: 9 }).length]);
for (const [f, n] of gz.sort((a, b) => b[1] - a[1]).slice(0, 6)) console.log(`${f} ${(n / 1024).toFixed(1)} KB gz`);
console.log('dist/terminal (City Terminal)');
const links = symlinks('dist');
if (links.length) { console.error(`dist holds ${links.length} symlink(s), e.g. ${links[0]}: the site must hold files only`); process.exit(1); }
