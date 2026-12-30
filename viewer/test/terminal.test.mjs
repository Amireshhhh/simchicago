import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, CommandError, suggest, HELP } from '../terminal/src/command.js';
import { format, parseHash } from '../terminal/src/route.js';
import { BADGES, PUBLIC_BADGES, CAUSAL, problems, receiptRows } from '../terminal/src/receipts.js';
import { condition, where, url, FilterError, run } from '../terminal/src/soql.js';

const S = { city: 'chi', space: 'board', board: 'streets' };

test('every command of the grammar table', () => {
  assert.deepEqual(parse('nyc', S).state, { city: 'nyc', space: 'board', board: 'streets', compare: undefined });
  assert.equal(parse('LA', { ...S, space: 'map' }).state.space, 'map');
  assert.deepEqual(parse('compare chi nyc', S).state, { city: 'chi', compare: 'nyc', space: 'board', board: 'streets' });
  assert.deepEqual(parse('map crashes 2024..2025 hex', S).state, { city: 'chi', space: 'map', layer: 'crashes', from: '2024', to: '2025', mode: 'hex' });
  assert.deepEqual(parse('map 311 rodents ward', S).state, { city: 'chi', space: 'map', layer: '311', geo: 'ward', mode: 'choropleth', q: 'rodents' });
  assert.deepEqual(parse('route 66 gaps 30d', S).state, { city: 'chi', space: 'lab', view: 'gaps', route: '66', days: '30' });
  assert.deepEqual(parse('ds 85ca-t3if', S).state, { city: 'chi', space: 'explore', ds: '85ca-t3if' });
  assert.deepEqual(parse('ds search traffic crashes', { ...S, city: 'nyc' }).state, { city: 'nyc', space: 'explore', q: 'traffic crashes' });
  assert.deepEqual(parse('find crashes', S).state, { city: 'chi', space: 'board', board: 'feed', q: 'crashes' });
  assert.equal(parse('help', S).help, true);
  assert.deepEqual(parse('sources', S).state, { city: 'chi', space: 'sources' });
  assert.equal(HELP.length, 10);
});

test('malformed commands are refused with a message; unknown text searches the catalog', () => {
  for (const bad of ['', 'compare chi', 'compare chi chi', 'compare chi tokyo', 'map buses', 'map crashes 2025..2024', 'map crashes rodents',
    'route 66', 'route 66 gaps 0d', 'ds', 'ds 12', 'ds search', 'find'])
    assert.throws(() => parse(bad, S), CommandError, bad);
  assert.deepEqual(parse('pothole complaints', S).state, { city: 'chi', space: 'explore', q: 'pothole complaints' });
  assert.ok(suggest('comp').every((s) => s.startsWith('comp')));
});

test('every command state survives the URL round trip', () => {
  for (const c of ['nyc', 'compare chi nyc', 'map crashes 2024..2025 hex', 'map 311 rodents ward', 'route 66 gaps 30d', 'ds 85ca-t3if',
    'ds search traffic crashes', 'find crashes', 'permits', 'lab', 'sources']) {
    const st = Object.fromEntries(Object.entries(parse(c, S).state).filter(([, v]) => v !== undefined));
    const back = parseHash(format(st));
    for (const [k, v] of Object.entries(st)) assert.equal(back[k], v, `${c}: ${k}`);
  }
  assert.equal(format({ city: 'nyc', space: 'map', layer: 'crashes', mode: 'hex' }), '#/nyc/map?layer=crashes&mode=hex');
  assert.equal(parseHash('#/xx/yy').city, 'chi');
});

test('badges and the causal rule match simchi/terminal/receipts.py', () => {
  const py = readFileSync(new URL('../../simchi/terminal/receipts.py', import.meta.url), 'utf8');
  const pyBadges = py.match(/^BADGES = \(([^)]*)\)/m)[1].match(/"([^"]+)"/g).map((s) => s.slice(1, -1));
  assert.deepEqual(BADGES, pyBadges);
  assert.equal(BADGES.length, 5);
  assert.ok(!PUBLIC_BADGES.includes('Exploratory'));
  const pyCausal = py.match(/CAUSAL = re\.compile\(r"([^"]+)"/)[1];
  assert.equal(CAUSAL.source, pyCausal);
  for (const w of ['causes', 'leads to', 'kills', 'drives', 'caused', 'driving']) assert.ok(CAUSAL.test(`x ${w} y`), w);
  for (const w of ['because', 'driver', 'skills', 'leader']) assert.ok(!CAUSAL.test(`x ${w} y`), w);
});

test('receipt problems', () => {
  const rec = { source: 'pinned', file: 'f', sha256: 'a', title: 't', module: 'm', commit: 'c' };
  assert.deepEqual(problems({ badge: 'Measured', title: 'ok', receipt: rec }), []);
  assert.deepEqual(problems({ badge: 'Measured', title: 'ok' }), ['no receipt']);
  assert.deepEqual(problems({ badge: 'Exploratory', title: 'x', receipt: rec }), ['Exploratory item in a public view']);
  assert.deepEqual(problems({ badge: 'Exploratory', title: 'x', receipt: rec }, { isPublic: false }), []);
  assert.deepEqual(problems({ badge: 'Likely', receipt: rec }), ['badge "Likely" is not one of the five']);
  assert.deepEqual(problems({ badge: 'Insufficient data' }), ['Insufficient data without a reason']);
  assert.match(problems({ badge: 'Measured', title: 'Speed kills', receipt: rec })[0], /causal wording/);
  assert.deepEqual(problems({ badge: 'Pre-registered pass', title: 'Speed kills', receipt: rec, causal_test_passed: true }), []);
  assert.match(problems({ badge: 'Measured', receipt: { source: 'portal', dataset: {} } }).join(), /receipt lacks query/);
  assert.ok(receiptRows(rec, 'Measured').some(([k]) => k === 'code'));
});

test('typed SoQL filters: NaN and malformed values are refused, never sent', () => {
  assert.equal(condition({ field: 'injuries_fatal', type: 'Number', op: '>', value: '0' }), 'injuries_fatal > 0');
  for (const v of ['', 'abc', 'NaN', 'Infinity', '1e400', null]) assert.throws(() => condition({ field: 'x', type: 'Number', op: '=', value: v }), FilterError, String(v));
  assert.equal(condition({ field: 'crash_date', type: 'Floating Timestamp', op: '>=', value: '2025-01-01' }), "crash_date >= '2025-01-01T00:00:00'");
  assert.throws(() => condition({ field: 'crash_date', type: 'Floating Timestamp', op: '>=', value: '2025-13-45' }), FilterError);
  assert.equal(condition({ field: 'street', type: 'Text', op: '=', value: "O'Hare" }), "street = 'O''Hare'");
  assert.equal(condition({ field: 'street', type: 'Text', op: 'contains', value: 'ash' }), "upper(street) like '%ASH%'");
  assert.throws(() => condition({ field: 'n', type: 'Number', op: 'contains', value: '1' }), FilterError);
  assert.throws(() => condition({ field: 'a b', type: 'Text', op: '=', value: '1' }), FilterError);
  assert.throws(() => condition({ field: 'a', type: 'Text', op: '; drop', value: '1' }), FilterError);
  assert.equal(where([{ field: 'a', type: 'Number', value: '1' }, { field: 'b', type: 'Text', op: 'null' }]), '(a = 1) AND (b IS NULL)');
  assert.equal(url('chi', '85ca-t3if', { $limit: 5 }), 'https://data.cityofchicago.org/resource/85ca-t3if.json?%24limit=5');
  assert.throws(() => url('chi', 'bad'), FilterError);
});

test('SODA run: caches per URL and surfaces the portal message', async () => {
  let calls = 0;
  const ok = async () => { calls++; return { ok: true, status: 200, text: async () => '[{"n":"1"}]' }; };
  const u = 'https://x/resource/abcd-1234.json?a=1';
  assert.deepEqual(await run(u, { fetchImpl: ok }), [{ n: '1' }]);
  await run(u, { fetchImpl: ok });
  assert.equal(calls, 1);
  const bad = async () => ({ ok: false, status: 400, text: async () => '{"message":"No such column: foo"}' });
  await assert.rejects(run(u + '2', { fetchImpl: bad }), /400: No such column: foo/);
});

import { bin, inPoly, bbox } from '../terminal/src/geom.js';
test('map helpers: square-root bins, point in polygon with holes and multipolygons', () => {
  assert.equal(bin(0, 100), -1);
  assert.equal(bin(100, 100), 3);
  assert.equal(bin(1, 100), 0);       // sqrt(1)/sqrt(100) = 0.1 -> bin 0
  assert.equal(bin(36, 100), 2);      // 0.6 * 4 = 2.4
  const sq = { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]] };
  assert.ok(inPoly(1, 1, sq));
  assert.ok(!inPoly(5, 5, sq));       // inside the hole
  assert.ok(!inPoly(11, 5, sq));
  const mp = { type: 'MultiPolygon', coordinates: [[[[20, 20], [22, 20], [22, 22], [20, 22], [20, 20]]], sq.coordinates] };
  assert.ok(inPoly(21, 21, mp) && inPoly(1, 9, mp) && !inPoly(15, 15, mp));
  assert.deepEqual(bbox(mp), [0, 0, 22, 22]);
});

test('sources page: unread terms are said to be unread, read terms show their disclaimer, every dataset is linked', async () => {
  const { sourcesHtml, termsHtml } = await import('../terminal/src/sources.js');
  const unread = termsHtml({ status: 'not_read', why: 'not fetched', terms_url: 'https://example.org/terms' });
  assert.match(unread, /Terms not yet read by this project/);
  assert.doesNotMatch(unread, /verbatim/);
  const owner = termsHtml({ status: 'owner_read', read: '2026-12-08', terms_url: 'https://example.org/terms', why: 'x' });
  assert.match(owner, /Terms read by the project owner on 2026-12-08/);
  assert.match(owner, /No text of the terms is quoted here/);
  assert.match(owner, /href="https:\/\/example\.org\/terms"/);
  const s = { cities: [{ city: 'chi', name: 'Chicago', portal: 'City of Chicago', domain: 'data.example.org', home: 'https://data.example.org',
    catalog_api: 'https://data.example.org/api/catalog/v1', catalog_fetched_utc: '2026-12-06T00:00:00+00:00',
    terms: { status: 'read', read: '2026-11-12', doc: 'docs/DATASETS.md', terms_url: 'https://example.org/t', summary: 'S.', disclaimer: 'Use at <own> risk.' },
    datasets: [{ id: 'abcd-1234', name: 'Crashes', owner: null, link: 'https://data.example.org/d/abcd-1234', uses: ['a', 'b'] }] }],
    others: [{ name: 'Transit agency', home: 'https://t.example.org', credit: 'Data provided by T', status: 'read', read: '2026-11-12', doc: 'd', terms_url: 'https://t.example.org/t', summary: 'T.' }] };
  const h = sourcesHtml(s, 'chi');
  assert.match(h, /Use at &lt;own&gt; risk\./);
  assert.match(h, /href="https:\/\/data\.example\.org\/d\/abcd-1234"/);
  assert.match(h, /not stated in the catalog/);
  assert.match(h, /not affiliated with/);
  assert.match(h, /Data provided by T/);
  assert.equal(parse('sources', S).state.space, 'sources');
  assert.equal(parseHash(format({ city: 'la', space: 'sources' })).space, 'sources');
});

test('axis ticks cover the whole data range (no line drawn above the top tick)', async () => {
  globalThis.addEventListener ??= () => {};   // charts.js registers a window scroll listener at load
  const { ticks } = await import('../terminal/src/charts.js');
  for (const [lo, hi] of [[0, 190], [0, 9999], [0, 1], [-3, 7], [0, 152.4], [81, 199]]) {
    const t = ticks(Math.min(0, lo), hi);
    assert.ok(t[0] <= Math.min(0, lo) && t.at(-1) >= hi, `${lo}..${hi}: ${t}`);
    assert.ok(t.length <= 7, `${lo}..${hi}: ${t}`);
  }
});

test('every Lab card has a receipt: module, commit and each input file with its sha256', async () => {
  globalThis.addEventListener ??= () => {};
  const { labReceipt } = await import('../terminal/src/lab.js');
  const { receiptRows, problems } = await import('../terminal/src/receipts.js');
  const x = { commit: 'c'.repeat(40), archive: { stats2: [{ name: 'stats2-2026-11-13.csv.gz', sha256: 'a'.repeat(64) }, { name: 'stats2-2026-12-06.csv.gz', sha256: 'b'.repeat(64) }] },
    mirrors: { 'data/raw/mirror/bus_route_daily.csv.gz': 'd'.repeat(64) } };
  const r = await labReceipt(x, { module: 'simchi.findings.cta.wait', commit: 'e'.repeat(40), inputs: ['stats2', 'data/raw/mirror/bus_route_daily.csv.gz', 'data/transit/stops.json'] }, 'Weekday bus excess wait');
  assert.deepEqual(r.also.map((a) => [a.label, a.file, a.sha256]), [
    ['archive stats2', 'stats2-2026-11-13.csv.gz', 'a'.repeat(64)], ['archive stats2', 'stats2-2026-12-06.csv.gz', 'b'.repeat(64)],
    ['mirror', 'data/raw/mirror/bus_route_daily.csv.gz', 'd'.repeat(64)], ['repository file', 'data/transit/stops.json at commit eeeeeeeeeeee', undefined]]);
  assert.equal(r.data_as_of, 'archive days 2026-11-13 to 2026-12-06');
  const { createHash } = await import('node:crypto');
  assert.equal(r.sha256, createHash('sha256').update('a'.repeat(64) + 'b'.repeat(64) + 'd'.repeat(64)).digest('hex'));
  const rows = receiptRows(r, 'Exploratory');
  assert.ok(rows.some(([k, v]) => k === 'code' && v.includes('simchi.findings.cta.wait')));
  assert.ok(!rows.some(([, v]) => v.includes('undefined')));
  assert.deepEqual(problems({ title: 'Weekday bus excess wait', badge: 'Exploratory', receipt: r }, { isPublic: false }), []);
});

test('x labels are spaced by their width: full dates on a phone-width chart do not touch', async () => {
  globalThis.addEventListener ??= () => {};
  const { labelStep } = await import('../terminal/src/charts.js');
  const days = Array.from({ length: 24 }, (_, i) => `2026-11-${String(13 + (i % 18)).padStart(2, '0')}`);
  for (const plot of [300, 330, 600, 1200]) {
    const every = labelStep(days, plot);
    const gap = (every * plot) / (days.length - 1);
    assert.ok(gap >= 10 * 7 + 12, `plot ${plot}: every ${every}, gap ${gap}`);
    assert.ok(every === 1 || ((every - 1) * plot) / (days.length - 1) < 10 * 7 + 12, `plot ${plot}: step ${every} is larger than needed`);
  }
  assert.equal(labelStep(['Jan'], 300), 1);
});

test('the Explore catalog count has a receipt: catalog API, read time, pinned file and sha256', async () => {
  globalThis.addEventListener ??= () => {};
  const { catalogReceipt } = await import('../terminal/src/explore.js');
  const { problems, receiptRows } = await import('../terminal/src/receipts.js');
  const c = { portal: 'New York City', city: 'nyc', source: 'https://data.cityofnewyork.us/api/catalog/v1', fetched_utc: '2026-12-06T06:53:14+00:00', datasets: new Array(2425).fill({}) };
  const r = catalogReceipt(c, { file: 'data/portal/catalog_nyc.json.gz', sha256: 'f'.repeat(64), commit: 'a'.repeat(40) });
  assert.equal(r.title, 'New York City catalog: 2,425 datasets');
  assert.deepEqual(problems(r), []);
  const rows = Object.fromEntries(receiptRows(r.receipt, r.badge));
  assert.match(rows.query, /api\/catalog\/v1/);
  assert.match(rows.file, /data\/portal\/catalog_nyc\.json\.gz.*ffff/);
  assert.match(rows['data as of'], /2026-12-06T06:53:14/);
  assert.ok(problems(catalogReceipt(c, {})).includes('receipt lacks sha256'));   // no pin, no receipt
});

test('heat legend: each class shows the smallest and largest value it holds, no invented edges', async () => {
  const { heatBins } = await import('../terminal/src/charts.js');
  const flat = [98, 100, 438, 439, 700, 800, 1200, 1459];
  const b = heatBins(flat);
  // width (1459-98)/4 = 340.25: class edges 438.25, 778.5, 1118.75
  assert.deepEqual(b.ranges, [[98, 438], [439, 700], [800, 800], [1200, 1459]]);
  for (const v of flat) { const [lo, hi] = b.ranges[b.bin(v)]; assert.ok(lo <= v && v <= hi); }
  assert.ok(b.ranges.flat().every(Number.isInteger));
  assert.deepEqual(heatBins([5, 5]).ranges, [[5, 5], [null, null], [null, null], [null, null]]);
});

test('Explore shows portal descriptions as plain text', async () => {
  const { plainText } = await import('../terminal/src/explore.js');
  assert.equal(plainText('<b> Note: As of 5/20/2026 we added X.</b> -- Crash &amp; data'), 'Note: As of 5/20/2026 we added X. -- Crash & data');
  assert.equal(plainText('a &lt;script&gt; b'), 'a <script> b');   // decoded, then escaped by esc() where shown
});

test('the main site links to the City Terminal (published at terminal/ next to it)', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<a href="terminal\/"[^>]*>.*City Terminal<\/a>/);
  assert.match(readFileSync(new URL('../src/overview.js', import.meta.url), 'utf8'), /<a class="btn" href="terminal\/">City Terminal/);
  assert.match(readFileSync(new URL('../build.mjs', import.meta.url), 'utf8'), /const T = 'dist\/terminal'/);
});

test('site copies hold files, not symlinks (a relative link would become an absolute path into the source)', async () => {
  const { copyTree, symlinks } = await import('../copytree.mjs');
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-'));
  fs.mkdirSync(`${t}/src/a`, { recursive: true }); fs.mkdirSync(`${t}/src/b`);
  fs.writeFileSync(`${t}/src/a/f.pbf`, 'glyphs'); fs.symlinkSync('../a/f.pbf', `${t}/src/b/f.pbf`);
  assert.deepEqual(symlinks(`${t}/src`), [`${t}/src/b/f.pbf`]);
  copyTree(`${t}/src`, `${t}/dst`);
  fs.rmSync(`${t}/src`, { recursive: true });            // as in live.yml: the cached site without its source
  assert.deepEqual(symlinks(`${t}/dst`), []);
  assert.equal(fs.readFileSync(`${t}/dst/b/f.pbf`, 'utf8'), 'glyphs');
  fs.rmSync(t, { recursive: true });
});
