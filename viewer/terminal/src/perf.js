// Frame-rate harness for the e2e budget (docs/TERMINAL_DESIGN.md 9): 100,000 points in a deck.gl
// ScatterplotLayer over MapLibre, panned for a fixed time while requestAnimationFrame intervals are recorded.
// Positions are synthetic (a fixed-seed generator); nothing here is shown to users.
import * as maplibregl from 'maplibre-gl';
import { MapboxOverlay, ScatterplotLayer } from './deckparts.js';

maplibregl.setWorkerUrl(new URL('maplibre-gl-worker.mjs', location.href).href);
const N = +(new URLSearchParams(location.search).get('n') || 100000);
let s = 1;
const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
const pos = new Float32Array(N * 2);
for (let i = 0; i < N; i++) { pos[2 * i] = -87.94 + rnd() * 0.42; pos[2 * i + 1] = 41.64 + rnd() * 0.38; }
const map = new maplibregl.Map({ container: 'm', style: { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#090b0e' } }] },
  center: [-87.73, 41.83], zoom: 10, attributionControl: false });
const overlay = new MapboxOverlay({ layers: [new ScatterplotLayer({ id: 'p', data: { length: N, attributes: { getPosition: { value: pos, size: 2 } } }, getRadius: 2, radiusUnits: 'pixels', getFillColor: [51, 140, 237, 200] })] });
map.addControl(overlay);
window.__perf = (ms = 5000) => new Promise((resolve) => {
  const iv = [];
  let last = performance.now(), t0 = last, dir = 1;
  const step = (t) => {
    iv.push(t - last); last = t;
    map.panBy([dir * 6, 0], { duration: 0 });
    if (iv.length % 90 === 0) dir = -dir;
    if (t - t0 < ms) requestAnimationFrame(step);
    else { iv.shift(); iv.sort((a, b) => a - b); resolve({ points: N, frames: iv.length, median_ms: iv[Math.floor(iv.length / 2)], p95_ms: iv[Math.floor(iv.length * 0.95)], seconds: ms / 1000 }); }
  };
  requestAnimationFrame(step);
});
map.on('load', () => { document.body.dataset.ready = '1'; });
