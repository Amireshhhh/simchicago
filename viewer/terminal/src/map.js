// Map space: MapLibre GL + self-hosted Protomaps PMTiles basemap (dark terminal / light print styles), deck.gl
// layers (H3 hexagons, points, clusters, choropleths, CTA lines, live vehicle trails), layer stack, time slider,
// linked monthly chart, inspector with "open in Explore", split view (two periods, locked colour scale).
import * as maplibregl from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import { layers as pmLayers, namedFlavor } from '@protomaps/basemaps';
let MapboxOverlay, ScatterplotLayer, GeoJsonLayer, PathLayer, H3HexagonLayer, cellToLatLng;
import { esc, badgeHtml } from './receipts.js';
import { columns, fmt, monthLabel } from './charts.js';
import { localToLonLat } from '../../src/core.js';
import { format } from './route.js';

const VIEW = { chi: [-87.68, 41.84, 10], nyc: [-73.94, 40.70, 10], la: [-118.41, 34.02, 9.6] };
const GEO_FOR = { chi: { '311': 'ward', permits: 'community_area', crashes: 'ward' }, nyc: { '311': 'community_district', permits: 'community_district', crashes: 'borough' }, la: { permits: 'council_district', crashes: 'council_district' } };
const LAYER_NAME = { crashes: 'Crashes', '311': '311 requests', permits: 'Permits issued', routes: 'CTA routes', live: 'Live vehicles' };
let protocolAdded = false;

const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const rgb = (hex) => { const h = hex.replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
const ramp = () => ['--seq1', '--seq2', '--seq3', '--seq4'].map((v) => rgb(css(v)));
export function bin(v, max) { if (!(v > 0) || !(max > 0)) return -1; return Math.min(3, Math.floor((Math.sqrt(v) / Math.sqrt(max)) * 4)); }

/** point in polygon (ray casting) over GeoJSON Polygon / MultiPolygon coordinates */
export function inPoly(x, y, geom) {
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
  for (const poly of polys) {
    let inside = false;
    for (let r = 0; r < poly.length; r++) {
      const ring = poly[r];
      let c = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
      }
      if (r === 0) inside = c; else if (c) inside = false;   // holes
    }
    if (inside) return true;
  }
  return false;
}
function bbox(geom) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  const walk = (x) => { if (typeof x[0] === 'number') { a = Math.min(a, x[0]); b = Math.min(b, x[1]); c = Math.max(c, x[0]); d = Math.max(d, x[1]); } else x.forEach(walk); };
  walk(geom.coordinates);
  return [a, b, c, d];
}

async function basemapStyle(ctx, city) {
  const th = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  let bm = null;
  try { bm = await ctx.load('basemap.json'); } catch { /* no basemap in this build */ }
  const base = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': css('--page') } }] };
  if (!bm || !bm.files?.[`${city}.pmtiles`]) return { style: base, bm: null };
  if (!protocolAdded) { maplibregl.addProtocol('pmtiles', new Protocol().tile); protocolAdded = true; }
  const root = new URL(`basemap/`, location.href).href;
  return {
    bm,
    style: {
      version: 8,
      glyphs: `${root}fonts/{fontstack}/{range}.pbf`,
      sprite: `${root}sprites/v4/${th}`,
      sources: { protomaps: { type: 'vector', url: `pmtiles://${root}${city}.pmtiles`, attribution: '' } },
      layers: pmLayers('protomaps', namedFlavor(th), { lang: 'en' }),
    },
  };
}

let setup = false;
function once() {
  if (setup) return;
  setup = true;
  maplibregl.setWorkerUrl(new URL('maplibre-gl-worker.mjs', location.href).href);
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = 'maplibre-gl.css';
  document.head.append(l);
}

export async function render(host, ctx, st) {
  once();
  ({ MapboxOverlay, ScatterplotLayer, GeoJsonLayer, PathLayer, H3HexagonLayer, cellToLatLng } = await import('./deckparts.js'));
  const city = st.city;
  const idx = ctx.index?.cities?.[city] || {};
  const M = idx.map || {}, G = idx.geo || {};
  const avail = ['crashes', '311', 'permits', ...(city === 'chi' ? ['routes', 'live'] : [])];
  const first = avail.includes(st.layer) ? st.layer : 'crashes';
  const stack = avail.map((id) => ({ id, on: id === first || (id === 'routes' && first === 'live'), opacity: id === 'routes' ? 0.7 : 0.85 }));
  stack.sort((a, b) => (b.on ? 1 : 0) - (a.on ? 1 : 0));
  const S = { mode: st.mode || (first === 'crashes' ? 'hex' : 'choropleth'), geo: st.geo, q: st.q || '', serious: false, sel: null, split: !!st.split };

  host.innerHTML = `<div class="mapwrap"><aside class="mapside" aria-label="Map controls">
      <h2>Map · ${esc(ctx.cityName(city))}</h2>
      <div><h3 class="units" style="margin:0 0 4px">Layers (top draws first)</h3><ul class="layers" id="ls"></ul></div>
      <div class="timebar" id="tb"></div>
      <div id="lc"></div>
      <div class="inspector" id="ins" aria-live="polite"><span class="units">Click the map to inspect.</span></div>
      <div id="geo"></div>
    </aside><div class="maps" id="maps"></div></div>`;
  ctx.status('loading map layers');

  /* ----- data ----- */
  const data = {};
  const loadLayer = async (id) => {
    if (data[id] !== undefined) return data[id];
    const m = M[id];
    try {
      if (id === 'crashes' && m?.bin) {
        const [buf, hx] = await Promise.all([fetch(ctx.url(m.bin)).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); }), ctx.load(m.hex)]);
        data[id] = { kind: 'points', meta: m, pts: new Float32Array(buf), hex: hx.hex, months: m.months };
      } else if ((id === '311' || id === 'permits') && m?.json) {
        const j = await ctx.load(m.json);
        data[id] = { kind: 'areas', meta: m, ...j };
      } else if (id === 'routes' && M.cta_routes) {
        data[id] = { kind: 'lines', meta: M.cta_routes, fc: await ctx.load(M.cta_routes.file) };
      } else if (id === 'live') {
        const [snap, fr] = await Promise.all([fetch(new URL('../live/latest.json', location.href)).then((r) => (r.ok ? r.json() : null)), ctx.load('frame.json')]);
        data[id] = snap ? { kind: 'live', snap, frame: fr } : null;
      } else data[id] = null;
    } catch (e) { data[id] = null; ctx.status(`${id}: ${e.message}`, true); }
    return data[id];
  };
  const geoCache = {};
  const loadGeo = async (layer) => {
    if (geoCache[layer] !== undefined) return geoCache[layer];
    const g = G[layer];
    geoCache[layer] = g?.file ? { meta: g, fc: await ctx.load(g.file).catch(() => null) } : null;
    if (geoCache[layer]?.fc) for (const f of geoCache[layer].fc.features) f.bb = bbox(f.geometry);
    return geoCache[layer];
  };
  await Promise.all(avail.map(loadLayer));
  for (const l of stack) if (!data[l.id]) l.on = false;
  if (!stack.some((l) => l.on)) { const f = stack.find((l) => data[l.id]); if (f) f.on = true; }
  stack.sort((a, b) => (b.on ? 1 : 0) - (a.on ? 1 : 0) || (data[b.id] ? 1 : 0) - (data[a.id] ? 1 : 0));

  /* ----- time: months common to the analysis layers ----- */
  const monthsOf = (d) => (d?.kind === 'points' ? d.months : d?.kind === 'areas' ? d.months : []);
  const months = [...new Set(avail.flatMap((id) => monthsOf(data[id])))].sort();
  const yIdx = (y, end) => { const ms = months.filter((m) => m.startsWith(y)); return ms.length ? months.indexOf(end ? ms[ms.length - 1] : ms[0]) : -1; };
  let r0 = st.from ? Math.max(0, yIdx(st.from, false)) : Math.max(0, months.length - 12);
  let r1 = st.to ? yIdx(st.to, true) : months.length - 1;
  if (r1 < 0) r1 = months.length - 1;
  if (r0 > r1) r0 = r1;
  // split: the right map shows the period of the same length immediately before
  const period = (side) => (side === 0 ? [r0, r1] : [Math.max(0, r0 - (r1 - r0 + 1)), Math.max(0, r0 - 1)]);

  /* ----- aggregation ----- */
  const active = () => stack.find((l) => l.on && data[l.id] && ['crashes', '311', 'permits'].includes(l.id))?.id;
  const geoLayerFor = (id) => S.geo && G[S.geo] ? S.geo : GEO_FOR[city]?.[id];
  const typeOk = (d, ti) => !S.q || S.q.split(/\s+/).every((w) => d.types[ti].toLowerCase().includes(w.replace(/s$/, '').toLowerCase()));
  function crashMonthIdx(d, a, b) { const ma = d.months.indexOf(months[a]), mb = d.months.indexOf(months[b]); return [ma < 0 ? 0 : ma, mb < 0 ? d.months.length - 1 : mb]; }
  function hexAgg(d, res, [a, b]) {
    const h = d.hex[String(res)];
    if (!h) return [];
    const [ma, mb] = crashMonthIdx(d, a, b);
    const acc = new Map();
    for (const [ci, m, n, s] of h.rows) if (m >= ma && m <= mb) acc.set(ci, (acc.get(ci) || 0) + (S.serious ? s : n));
    return [...acc].filter(([, v]) => v > 0).map(([ci, v]) => ({ hex: h.cells[ci], v }));
  }
  function pointsIn(d, [a, b]) {
    const [ma, mb] = crashMonthIdx(d, a, b);
    const P = d.pts, out = [];
    for (let i = 0; i < P.length; i += 4) if (P[i + 2] >= ma && P[i + 2] <= mb && (!S.serious || P[i + 3] === 1)) out.push(i);
    return out;
  }
  async function areaAgg(id, [a, b]) {
    const d = data[id];
    const out = new Map();
    if (!d) return out;
    if (d.kind === 'areas') {
      const mi = new Set(d.months.map((m, i) => [m, i]).filter(([m]) => m >= months[a] && m <= months[b]).map(([, i]) => i));
      const nycBoro = city === 'nyc' && geoLayerFor(id) === 'borough';
      const codes = M.borough_codes ? Object.fromEntries(Object.entries(M.borough_codes).map(([n, c]) => [String(c), n])) : {};
      for (const [ti, ai, m, n] of d.rows) {
        if (!mi.has(m) || !typeOk(d, ti)) continue;
        let k = d.areas[ai];
        if (nycBoro) { k = codes[String(Math.floor(+k / 100))]; if (!k) continue; }
        out.set(k, (out.get(k) || 0) + n);
      }
      return out;
    }
    if (d.kind === 'points') {   // crash choropleth: point in polygon, bbox prefilter
      const g = await loadGeo(geoLayerFor(id));
      if (!g?.fc) return out;
      const P = d.pts;
      for (const i of pointsIn(d, [a, b])) {
        const x = P[i], y = P[i + 1];
        for (const f of g.fc.features) {
          const bb = f.bb;
          if (x < bb[0] || x > bb[2] || y < bb[1] || y > bb[3]) continue;
          if (inPoly(x, y, f.geometry)) { const k = String(f.properties.id).toUpperCase(); out.set(k, (out.get(k) || 0) + 1); break; }
        }
      }
    }
    return out;
  }
  const norm = (id, k) => (city === 'nyc' && geoLayerFor(id) === 'borough' ? String(k).toUpperCase() : String(k));

  /* ----- maps ----- */
  const mapsEl = host.querySelector('#maps');
  const views = [];
  async function makeMap(side) {
    const c = document.createElement('div');
    c.className = 'mapc';
    c.innerHTML = `<div class="lbl" id="lbl${side}"></div><div class="attrib"></div>`;
    mapsEl.append(c);
    const { style, bm } = await basemapStyle(ctx, city);
    const [lon, lat, z] = VIEW[city];
    const map = new maplibregl.Map({ container: c, style, center: [lon, lat], zoom: z, attributionControl: false, dragRotate: false, pitchWithRotate: false });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    c.querySelector('.attrib').innerHTML = `${bm ? 'Basemap <a href="https://protomaps.com" target="_blank" rel="noopener">Protomaps</a> · ' : 'No basemap in this build · '}<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a> · data: ${esc(ctx.cityName(city))} open data portal${city === 'chi' ? ', CTA' : ''}`;
    const overlay = new MapboxOverlay({ interleaved: false, layers: [], getTooltip: tooltip });
    map.addControl(overlay);
    map.on('zoomend', () => draw());
    map.on('error', (e) => ctx.status(`map: ${e.error?.message || e.message || 'error'}`, true));
    const v = { map, overlay, side, el: c };
    views.push(v);
    return v;
  }
  function syncCameras() {
    if (views.length < 2) return;
    let lock = false;
    for (const a of views) a.map.on('move', () => {
      if (lock) return; lock = true;
      for (const b of views) if (b !== a) b.map.jumpTo({ center: a.map.getCenter(), zoom: a.map.getZoom() });
      lock = false;
    });
  }
  function tooltip(info) {
    const o = info.object;
    if (!o) return null;
    if (o.hex) return { html: `<b>${fmt(o.v)}</b> ${S.serious ? 'serious crashes' : 'crashes'}<br><span class="units">H3 cell ${o.hex}</span>`, className: 'tip' };
    if (o.properties?.route) return { html: `<b>${esc(o.properties.route)}</b> ${esc(o.properties.name)}<br>${o.properties.trips_weekday ?? '–'} weekday trips (direction ${esc(o.properties.direction)})`, className: 'tip' };
    if (o.properties?.id != null) return { html: `<b>${esc(o.properties.id)}</b><br>${fmt(o.properties._v ?? 0)} ${esc(unitsOf(active()))}`, className: 'tip' };
    if (o.vid) return { html: `<b>${esc(o.label)}</b> ${esc(o.mode)}<br>${o.n} polls in the trail`, className: 'tip' };
    if (o.c != null) return { html: `<b>${fmt(o.c)}</b> ${S.serious ? 'serious crashes' : 'crashes'} in this cluster`, className: 'tip' };
    return null;
  }
  const unitsOf = (id) => (id === 'crashes' ? (S.serious ? 'serious crashes' : 'crashes') : id === '311' ? 'requests' : id === 'permits' ? 'permits issued' : '');

  /* ----- drawing ----- */
  let drawing = 0;
  async function draw() {
    const token = ++drawing;
    const R = ramp();
    // locked scale: one maximum over every visible view
    const perView = [];
    for (const v of views) {
      const per = period(v.side);
      const layers = [];
      const vals = [];
      const ordered = [...stack].reverse();
      for (const l of ordered) {
        if (!l.on) continue;
        const d = data[l.id];
        if (!d) continue;
        const res = v.map.getZoom() < 10.5 ? 7 : v.map.getZoom() < 12.5 ? 8 : 9;
        if (l.id === 'crashes' && (S.mode === 'hex' || S.mode === 'cluster')) {
          const cells = hexAgg(d, S.mode === 'cluster' ? Math.max(7, res - 1) : res, per);
          vals.push(...cells.map((c) => c.v));
          layers.push({ l, kind: S.mode, cells });
        } else if (l.id === 'crashes' && S.mode === 'points') {
          layers.push({ l, kind: 'points', idx: pointsIn(d, per), d });
        } else if (['crashes', '311', 'permits'].includes(l.id)) {
          const g = await loadGeo(geoLayerFor(l.id));
          const agg = await areaAgg(l.id, per);
          if (g?.fc) for (const f of g.fc.features) vals.push(agg.get(norm(l.id, f.properties.id)) || 0);
          layers.push({ l, kind: 'choropleth', g, agg });
        } else layers.push({ l, kind: d.kind, d });
      }
      perView.push({ v, layers, vals, per });
    }
    if (token !== drawing) return;
    const max = Math.max(1, ...perView.flatMap((p) => p.vals));
    for (const { v, layers, per } of perView) {
      const deck = [];
      for (const x of layers) {
        const op = x.l.opacity, id = `${x.l.id}-${v.side}`;
        if (x.kind === 'hex') deck.push(new H3HexagonLayer({ id, data: x.cells, getHexagon: (o) => o.hex, getFillColor: (o) => [...R[Math.max(0, bin(o.v, max))], 220], extruded: false, stroked: false, opacity: op, pickable: true, updateTriggers: { getFillColor: [max, R.join()] } }));
        else if (x.kind === 'cluster') deck.push(new ScatterplotLayer({ id, data: x.cells.map((c) => { const [la, lo] = cellToLatLng(c.hex); return { p: [lo, la], c: c.v }; }), getPosition: (o) => o.p, getRadius: (o) => 40 + 900 * Math.sqrt(o.c / max), radiusUnits: 'meters', getFillColor: [...rgb(css('--s2')), 170], stroked: true, getLineColor: [...rgb(css('--panel')), 200], lineWidthMinPixels: 1, opacity: op, pickable: true, updateTriggers: { getRadius: [max] } }));
        else if (x.kind === 'points') {
          const P = x.d.pts, n = x.idx.length;
          const pos = new Float32Array(n * 2);
          for (let k = 0; k < n; k++) { pos[2 * k] = P[x.idx[k]]; pos[2 * k + 1] = P[x.idx[k] + 1]; }
          deck.push(new ScatterplotLayer({ id, data: { length: n, attributes: { getPosition: { value: pos, size: 2 } } }, getRadius: 2.5, radiusUnits: 'pixels', getFillColor: [...rgb(css('--s2')), 200], opacity: op, pickable: false }));
        } else if (x.kind === 'choropleth' && x.g?.fc) {
          const fc = { ...x.g.fc, features: x.g.fc.features.map((f) => ({ ...f, properties: { ...f.properties, _v: x.agg.get(norm(x.l.id, f.properties.id)) || 0 } })) };
          deck.push(new GeoJsonLayer({ id, data: fc, filled: true, stroked: true, getFillColor: (f) => { const b = bin(f.properties._v, max); return b < 0 ? [0, 0, 0, 0] : [...R[b], 210]; },
            getLineColor: (f) => (S.sel && String(f.properties.id) === String(S.sel.id) ? rgb(css('--accent')) : [...rgb(css('--ink2')), 120]), getLineWidth: (f) => (S.sel && String(f.properties.id) === String(S.sel.id) ? 3 : 1), lineWidthUnits: 'pixels',
            opacity: op, pickable: true, onClick: (info) => select(x.l.id, info.object), updateTriggers: { getFillColor: [max, R.join(), per.join()], getLineColor: [S.sel?.id], getLineWidth: [S.sel?.id] } }));
        } else if (x.kind === 'lines') deck.push(new GeoJsonLayer({ id, data: x.d.fc, stroked: true, filled: false, getLineColor: (f) => [...rgb(f.properties.color || '#888888'), 255], getLineWidth: (f) => (f.properties.mode === 'rail' ? 3 : 1.2), lineWidthUnits: 'pixels', opacity: op, pickable: true }));
        else if (x.kind === 'live') {
          const fr = x.d.frame, o = [fr.e0, fr.n0];
          const veh = (x.d.snap.vehicles || []).map((q) => ({ vid: q.id, label: q.route, mode: q.mode, n: q.track.length, path: q.track.map((t) => localToLonLat(t[1], t[2], o)) }));
          deck.push(new PathLayer({ id: id + '-t', data: veh, getPath: (q) => q.path, getColor: (q) => [...rgb(q.mode === 'train' ? css('--s2') : css('--s1')), 160], getWidth: 2, widthUnits: 'pixels', opacity: op, pickable: true }));
          deck.push(new ScatterplotLayer({ id: id + '-p', data: veh, getPosition: (q) => q.path[q.path.length - 1], getRadius: 3.5, radiusUnits: 'pixels', getFillColor: (q) => rgb(q.mode === 'train' ? css('--s2') : css('--s1')), opacity: op, pickable: true }));
        }
      }
      v.overlay.setProps({ layers: deck });
      host.querySelector(`#lbl${v.side}`).textContent = months.length ? `${monthLabel(months[per[0]])} – ${monthLabel(months[per[1]])}` : ctx.cityName(city);
    }
    legend(max);
    linked();
  }

  /* ----- side panel ----- */
  function layerStack() {
    const ls = host.querySelector('#ls');
    ls.innerHTML = stack.map((l, i) => {
      const d = data[l.id], m = M[l.id === 'routes' ? 'cta_routes' : l.id];
      const missing = !d ? `<span class="units">${esc(m?.reason || (l.id === 'live' ? 'no live snapshot published' : 'not in this build'))}</span>` : '';
      const extra = l.id === 'crashes' && d ? `<div class="row"><label for="md">show as</label><select id="md">${['hex', 'cluster', 'points', 'choropleth'].map((x) => `<option ${S.mode === x ? 'selected' : ''}>${x}</option>`).join('')}</select>
          <label><input type="checkbox" id="ser" ${S.serious ? 'checked' : ''} ${d.meta?.severity ? '' : 'disabled'}> ${esc(d.meta?.severity || 'severity not published')}</label></div>`
        : (l.id === '311' || l.id === 'permits') && d ? `<div class="row"><label for="fq-${l.id}">type contains</label><input id="fq-${l.id}" value="${esc(S.q)}" style="width:8em"></div>` : '';
      const geoSel = ['crashes', '311', 'permits'].includes(l.id) && d ? `<div class="row"><label for="g-${l.id}">areas</label><select id="g-${l.id}">${Object.entries(G).filter(([, g]) => g.file).map(([k, g]) => `<option value="${k}" ${geoLayerFor(l.id) === k ? 'selected' : ''} ${l.id !== 'crashes' && (k !== GEO_FOR[city]?.[l.id] && !(city === 'nyc' && k === 'borough')) ? 'disabled' : ''}>${esc(g.label)}</option>`).join('')}</select></div>` : '';
      return `<li data-i="${i}"><div class="row"><input type="checkbox" id="on-${l.id}" ${l.on ? 'checked' : ''} ${d ? '' : 'disabled'}><label for="on-${l.id}">${esc(LAYER_NAME[l.id])}</label>
        <button data-up="${i}" aria-label="move ${esc(LAYER_NAME[l.id])} up" ${i === 0 ? 'disabled' : ''}>↑</button><button data-dn="${i}" aria-label="move ${esc(LAYER_NAME[l.id])} down" ${i === stack.length - 1 ? 'disabled' : ''}>↓</button></div>
        ${d ? `<div class="row"><label for="op-${l.id}">opacity</label><input type="range" id="op-${l.id}" min="0" max="1" step="0.05" value="${l.opacity}"></div>${extra}${geoSel}` : missing}
        ${m?.badge && d ? `<div class="row">${badgeHtml(m.badge)}<button data-rc="${l.id}">receipt</button>${m.receipt?.dataset?.id ? `<button data-ex="${l.id}">open in Explore</button>` : ''}</div>` : ''}</li>`;
    }).join('');
    stack.forEach((l, i) => {
      const q = (s) => ls.querySelector(s);
      q(`#on-${l.id}`)?.addEventListener('change', (e) => { l.on = e.target.checked; S.sel = null; draw(); syncUrl(); });
      q(`#op-${l.id}`)?.addEventListener('input', (e) => { l.opacity = +e.target.value; draw(); });
      q(`#fq-${l.id}`)?.addEventListener('change', (e) => { S.q = e.target.value.trim(); draw(); syncUrl(); });
      q(`#g-${l.id}`)?.addEventListener('change', (e) => { S.geo = e.target.value; if (l.id === 'crashes') S.mode = 'choropleth'; S.sel = null; layerStack(); draw(); syncUrl(); });
      q(`[data-up="${i}"]`)?.addEventListener('click', () => { [stack[i - 1], stack[i]] = [stack[i], stack[i - 1]]; layerStack(); draw(); });
      q(`[data-dn="${i}"]`)?.addEventListener('click', () => { [stack[i + 1], stack[i]] = [stack[i], stack[i + 1]]; layerStack(); draw(); });
      q(`[data-rc="${l.id}"]`)?.addEventListener('click', () => ctx.receipt({ ...(M[l.id === 'routes' ? 'cta_routes' : l.id]), title: M[l.id === 'routes' ? 'cta_routes' : l.id]?.title }));
      q(`[data-ex="${l.id}"]`)?.addEventListener('click', () => ctx.go({ city, space: 'explore', ds: M[l.id].receipt.dataset.id }));
    });
    ls.querySelector('#md')?.addEventListener('change', (e) => { S.mode = e.target.value; layerStack(); draw(); syncUrl(); });
    ls.querySelector('#ser')?.addEventListener('change', (e) => { S.serious = e.target.checked; draw(); });
  }

  let timer = null;
  function timeBar() {
    const tb = host.querySelector('#tb');
    if (!months.length) { tb.innerHTML = '<span class="units">no monthly layer in this build</span>'; return; }
    tb.innerHTML = `<h3 class="units" style="margin:0">Time</h3>
      <div class="row"><label for="t0">from</label><input type="range" id="t0" min="0" max="${months.length - 1}" value="${r0}"><span class="num" id="t0l"></span></div>
      <div class="row"><label for="t1">to</label><input type="range" id="t1" min="0" max="${months.length - 1}" value="${r1}"><span class="num" id="t1l"></span></div>
      <div class="row"><button id="play" aria-pressed="false">play</button><label for="spd">speed</label><select id="spd"><option value="1200">1×</option><option value="600">2×</option><option value="300">4×</option></select>
      <label><input type="checkbox" id="spl" ${S.split ? 'checked' : ''}> split: previous period</label></div>`;
    const lab = () => { tb.querySelector('#t0l').textContent = monthLabel(months[r0]); tb.querySelector('#t1l').textContent = monthLabel(months[r1]); };
    lab();
    const t0 = tb.querySelector('#t0'), t1 = tb.querySelector('#t1');
    t0.oninput = () => { r0 = +t0.value; if (r0 > r1) { r1 = r0; t1.value = r1; } lab(); draw(); };
    t1.oninput = () => { r1 = +t1.value; if (r1 < r0) { r0 = r1; t0.value = r0; } lab(); draw(); };
    t0.onchange = t1.onchange = syncUrl;
    const play = tb.querySelector('#play');
    play.onclick = () => {
      if (timer) { clearInterval(timer); timer = null; play.setAttribute('aria-pressed', 'false'); play.textContent = 'play'; return; }
      const w = r1 - r0;
      play.setAttribute('aria-pressed', 'true'); play.textContent = 'pause';
      timer = setInterval(() => { r0 = r0 + 1 + w > months.length - 1 ? 0 : r0 + 1; r1 = r0 + w; t0.value = r0; t1.value = r1; lab(); draw(); }, +tb.querySelector('#spd').value);
    };
    tb.querySelector('#spl').onchange = async (e) => { S.split = e.target.checked; await layout(); syncUrl(); };
  }

  function legend(max) {
    const id = active();
    const el = host.querySelector('#geo');
    if (!id) { el.innerHTML = ''; return; }
    const R = ['--seq1', '--seq2', '--seq3', '--seq4'];
    const edges = [0, 1, 2, 3, 4].map((k) => Math.round((k / 4) ** 2 * max));
    const shape = id === 'crashes' && S.mode !== 'choropleth' ? (S.mode === 'hex' ? 'per H3 cell' : S.mode === 'cluster' ? 'circle area ∝ count' : 'one dot per crash') : `per ${G[geoLayerFor(id)]?.label?.toLowerCase() || 'area'}`;
    const g = G[geoLayerFor(id)];
    el.innerHTML = `<h3 class="units" style="margin:0 0 4px">Legend</h3><div class="lg">${S.mode === 'points' && id === 'crashes' ? '' : R.map((v, k) => `<i style="background:var(${v})"></i>${fmt(edges[k])}–${fmt(edges[k + 1])}`).join(' ')}</div>
      <div class="units">${esc(unitsOf(id))} ${esc(shape)}, ${S.split ? 'one scale for both maps' : 'selected period'}</div>
      ${g?.receipt && (S.mode === 'choropleth' || id !== 'crashes') ? `<div class="units">Boundaries: ${esc(g.label)} · sha256 <code>${esc(String(g.receipt.sha256).slice(0, 12))}</code> · ${g.receipt.pinned ? 'pinned in data/terminal/geo_manifest.json' : 'fetched, not pinned yet'}</div>` : ''}
      ${Object.entries(G).filter(([, x]) => !x.file).map(([k, x]) => `<div class="units">${esc(k.replace(/_/g, ' '))}: ${esc(x.reason)}</div>`).join('')}`;
  }

  async function linked() {
    const id = active(), el = host.querySelector('#lc');
    if (!id || !months.length) { el.innerHTML = ''; return; }
    const d = data[id];
    const vals = months.map(() => 0);
    if (d.kind === 'points') {
      const P = d.pts;
      const selFeat = S.sel?.layer === id ? S.sel.f : null;
      for (let i = 0; i < P.length; i += 4) {
        if (S.serious && P[i + 3] !== 1) continue;
        if (selFeat && !(P[i] >= selFeat.bb[0] && P[i] <= selFeat.bb[2] && P[i + 1] >= selFeat.bb[1] && P[i + 1] <= selFeat.bb[3] && inPoly(P[i], P[i + 1], selFeat.geometry))) continue;
        const k = months.indexOf(d.months[P[i + 2]]);
        if (k >= 0) vals[k]++;
      }
    } else if (d.kind === 'areas') {
      const selKey = S.sel?.layer === id ? String(S.sel.id) : null;
      for (const [ti, ai, m, n] of d.rows) {
        if (!typeOk(d, ti)) continue;
        if (selKey && d.areas[ai] !== selKey) continue;
        const k = months.indexOf(d.months[m]);
        if (k >= 0) vals[k] += n;
      }
    }
    const peak = vals.indexOf(Math.max(...vals));
    el.innerHTML = `<h3 style="font-size:13px;margin:0">${esc(LAYER_NAME[id])}${S.sel ? ` in ${esc(S.sel.id)}` : ''}${S.q && id !== 'crashes' ? ` matching "${esc(S.q)}"` : ''}: most in ${esc(monthLabel(months[peak]))} (${fmt(vals[peak])})</h3>
      <div class="units">${esc(unitsOf(id))} per month · click a column to show that month</div><div id="lcc"></div>`;
    columns(el.querySelector('#lcc'), { x: months, series: [{ name: unitsOf(id), values: vals }] }, { units: `${unitsOf(id)} per month`, height: 120 });
    el.querySelectorAll('#lcc rect').forEach((r, k) => (r.onclick = () => { r0 = r1 = k; timeBar(); draw(); syncUrl(); }));
  }

  async function select(id, f) {
    if (!f) return;
    const g = await loadGeo(geoLayerFor(id));
    const feat = g?.fc?.features.find((q) => String(q.properties.id) === String(f.properties.id));
    S.sel = S.sel?.id === f.properties.id ? null : { layer: id, id: f.properties.id, f: feat };
    const m = M[id];
    host.querySelector('#ins').innerHTML = S.sel ? `<h3 style="font-size:13px;margin:0">${esc(g.meta.label)} ${esc(f.properties.id)}</h3>
      <div><b class="num">${fmt(f.properties._v)}</b> ${esc(unitsOf(id))}, ${esc(monthLabel(months[r0]))} – ${esc(monthLabel(months[r1]))}</div>
      <div class="row" style="display:flex;gap:6px;margin-top:4px">${badgeHtml(m?.badge || 'Measured')}${m?.receipt?.dataset?.id ? `<button id="oex">open in Explore</button>` : ''}<button id="orc">receipt</button></div>` : '<span class="units">Click the map to inspect.</span>';
    host.querySelector('#oex')?.addEventListener('click', () => ctx.go({ city, space: 'explore', ds: m.receipt.dataset.id }));
    host.querySelector('#orc')?.addEventListener('click', () => ctx.receipt({ ...m, title: m.title }));
    draw();
  }

  function syncUrl() {
    const top = stack.find((l) => l.on)?.id;
    const s = { city, space: 'map', layer: top, mode: top === 'crashes' ? S.mode : undefined, geo: S.geo, q: S.q || undefined,
      from: months[r0]?.slice(0, 4), to: months[r1]?.slice(0, 4), split: S.split ? '1' : undefined };
    const h = format(s);
    if (location.hash !== h) history.replaceState(null, '', h);
  }

  async function layout() {
    for (const v of views.splice(0)) { v.map.remove(); v.el.remove(); }
    mapsEl.classList.toggle('split2', S.split);
    await makeMap(0);
    if (S.split) { await makeMap(1); syncCameras(); }
    await Promise.all(views.map((v) => new Promise((r) => (v.map.loaded() ? r() : v.map.once('load', r)))));
    draw();
  }

  layerStack();
  timeBar();
  await layout();
  const onTheme = async () => { await layout(); };
  addEventListener('ct-theme', onTheme);
  ctx.status(`map: ${avail.filter((id) => data[id]).length} of ${avail.length} layers available`);
  window.__ctMap = { views, draw, data };
  return () => { if (timer) clearInterval(timer); removeEventListener('ct-theme', onTheme); for (const v of views) v.map.remove(); delete window.__ctMap; };
}

