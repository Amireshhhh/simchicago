// SVG charts and a canvas map for City Terminal. No dependencies.
// Color roles come from CSS custom properties (validated dark slots 1-3); text never wears series color.
export const S = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)'];
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};

export function fmt(v, d) {
  if (v == null || Number.isNaN(v)) return '–';
  const a = Math.abs(v);
  if (d != null) return v.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });
  if (a >= 1e9) return (v / 1e9).toFixed(a >= 1e10 ? 0 : 1) + 'B';
  if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M';
  if (a >= 1e4) return (v / 1e3).toFixed(0) + 'K';
  if (a >= 100) return Math.round(v).toLocaleString('en-US');
  if (a >= 10) return v.toFixed(1);
  return v.toFixed(a >= 1 ? 2 : 3).replace(/\.?0+$/, '') || '0';
}
export const fmtInt = (v) => (v == null ? '–' : Math.round(v).toLocaleString('en-US'));
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtMonth = (d) => `${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`;

// ------------------------------------------------------------------ tooltip
let tipEl;
export function tip(html, ev) {
  if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'tip'; document.body.appendChild(tipEl); }
  if (html == null) { tipEl.style.display = 'none'; return; }
  tipEl.innerHTML = html; tipEl.style.display = 'block';
  const r = tipEl.getBoundingClientRect();
  let x = ev.clientX + 14, y = ev.clientY + 14;
  if (x + r.width > innerWidth - 8) x = ev.clientX - r.width - 14;
  if (y + r.height > innerHeight - 8) y = ev.clientY - r.height - 14;
  tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
}
const sw = (c) => `<span class="sw" style="background:${c}"></span>`;

function niceTicks(lo, hi, n = 5) {
  if (!(hi > lo)) { hi = lo + 1; }
  const span = hi - lo, step0 = span / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) || 10 * mag;
  const t = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) t.push(+v.toPrecision(12));
  return t;
}
function legend(host, series) {
  if (series.length < 2) return;
  const lg = document.createElement('div'); lg.className = 'legend';
  lg.innerHTML = series.map((s) => `<span><i style="background:${s.color}"></i>${s.name}</span>`).join('');
  host.appendChild(lg);
}
function frame(host, height) {
  host.innerHTML = ''; host.classList.add('chart');
  const W = Math.max(280, host.clientWidth || host.parentElement.clientWidth || 600);
  return { W, H: height };
}

// ------------------------------------------------------------------ line chart
// series: [{name, color, points: [[x, y], ...]}]; x is a Date (time) or number.
export function lineChart(host, { series, height = 230, yFmt = fmt, xFmt, time = true, yZero = true, xTitle, yTitle, refLines = [] }) {
  if (!series.length || !series.some((s) => s.points.length)) { host.innerHTML = '<div class="empty">no data for this selection</div>'; return; }
  const { W, H } = frame(host, height);
  legend(host, series);
  const m = { l: 56, r: 18, t: 10, b: yTitle || xTitle ? 38 : 26 };
  const xs = series.flatMap((s) => s.points.map((p) => +p[0])), ys = series.flatMap((s) => s.points.map((p) => p[1])).concat(refLines.map((r) => r.y));
  let x0 = Math.min(...xs), x1 = Math.max(...xs); if (x0 === x1) { x0 -= 1; x1 += 1; }
  let y0 = yZero ? Math.min(0, ...ys) : Math.min(...ys), y1 = Math.max(...ys); if (y0 === y1) y1 = y0 + 1;
  const yt = niceTicks(y0, y1, 4); y0 = Math.min(y0, yt[0]); y1 = Math.max(y1, yt[yt.length - 1]);
  const X = (v) => m.l + ((+v - x0) / (x1 - x0)) * (W - m.l - m.r), Y = (v) => H - m.b - ((v - y0) / (y1 - y0)) * (H - m.t - m.b);
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img' }, host);
  const g = el('g', { class: 'grid' }, svg), ax = el('g', { class: 'axis' }, svg);
  for (const t of yt) { el('line', { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t) }, g); el('text', { x: m.l - 8, y: Y(t) + 3.5, 'text-anchor': 'end' }, ax).textContent = yFmt(t); }
  // x ticks
  const nx = Math.max(2, Math.floor((W - m.l - m.r) / 90));
  if (time) {
    const span = (x1 - x0) / 864e5, ticks = [];
    const d0 = new Date(x0), d1 = new Date(x1);
    const stepM = span > 3650 ? 24 : span > 1460 ? 12 : span > 700 ? 6 : span > 300 ? 3 : 1;
    if (span > 45) {
      for (let y = d0.getUTCFullYear(), mo = 0; ; mo += stepM) {
        const d = Date.UTC(y, mo, 1); if (d > +d1) break; if (d >= +d0) ticks.push(d);
      }
    } else { for (let i = 0; i <= nx; i++) ticks.push(x0 + (i * (x1 - x0)) / nx); }
    const keep = ticks.filter((_, i) => i % Math.ceil(ticks.length / nx) === 0);
    for (const t of keep) el('text', { x: X(t), y: H - m.b + 16, 'text-anchor': 'middle' }, ax).textContent = xFmt ? xFmt(new Date(t)) : (span > 45 ? (stepM >= 12 ? new Date(t).getUTCFullYear() : fmtMonth(new Date(t))) : new Date(t).toISOString().slice(5, 10));
  } else {
    const xt = niceTicks(x0, x1, nx);
    for (const t of xt) if (t >= x0 && t <= x1) el('text', { x: X(t), y: H - m.b + 16, 'text-anchor': 'middle' }, ax).textContent = xFmt ? xFmt(t) : fmt(t);
  }
  el('line', { class: 'base', x1: m.l, x2: W - m.r, y1: Y(Math.max(y0, 0)), y2: Y(Math.max(y0, 0)) }, svg);
  if (xTitle) el('text', { class: 'vlabel', x: W - m.r, y: H - 4, 'text-anchor': 'end' }, svg).textContent = xTitle;
  if (yTitle) el('text', { class: 'vlabel', x: m.l, y: H - 4, 'text-anchor': 'start' }, svg).textContent = '↑ ' + yTitle;
  for (const r of refLines) {
    el('line', { x1: m.l, x2: W - m.r, y1: Y(r.y), y2: Y(r.y), stroke: 'var(--text-tertiary)', 'stroke-dasharray': '4 4' }, svg);
    el('text', { class: 'vlabel', x: W - m.r, y: Y(r.y) - 5, 'text-anchor': 'end' }, svg).textContent = r.label;
  }
  for (const s of series) {
    const pts = s.points.filter((p) => p[1] != null);
    if (!pts.length) continue;
    if (s.area) el('path', { d: `M${X(pts[0][0])},${Y(Math.max(y0, 0))}` + pts.map((p) => `L${X(p[0])},${Y(p[1])}`).join('') + `L${X(pts[pts.length - 1][0])},${Y(Math.max(y0, 0))}Z`, fill: s.color, opacity: 0.12 }, svg);
    el('path', { d: pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(''), fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-dasharray': s.dash || '' }, svg);
    if (pts.length <= 40 && !s.noDots) for (const p of pts) el('circle', { cx: X(p[0]), cy: Y(p[1]), r: 2.6, fill: s.color, stroke: 'var(--surface-1)', 'stroke-width': 1.5 }, svg);
  }
  // crosshair
  const xh = el('line', { class: 'xh', y1: m.t, y2: H - m.b, visibility: 'hidden' }, svg);
  const allX = [...new Set(xs)].sort((a, b) => a - b);
  const hit = el('rect', { class: 'hit', x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b }, svg);
  hit.addEventListener('mousemove', (ev) => {
    const r = svg.getBoundingClientRect(), px = ((ev.clientX - r.left) / r.width) * W;
    const xv = x0 + ((px - m.l) / (W - m.l - m.r)) * (x1 - x0);
    let best = allX[0]; for (const v of allX) if (Math.abs(v - xv) < Math.abs(best - xv)) best = v;
    xh.setAttribute('x1', X(best)); xh.setAttribute('x2', X(best)); xh.setAttribute('visibility', 'visible');
    const head = time ? (xFmt ? xFmt(new Date(best)) : new Date(best).toISOString().slice(0, 10)) : (xFmt ? xFmt(best) : fmt(best));
    const rows = series.map((s) => { const p = s.points.find((q) => +q[0] === best); return p ? `${sw(s.color)}${s.name}: <b>${yFmt(p[1])}</b>` : ''; }).filter(Boolean);
    tip(`<div class="tk">${head}</div>${rows.join('<br>')}`, ev);
  });
  hit.addEventListener('mouseleave', () => { xh.setAttribute('visibility', 'hidden'); tip(null); });
}

// ------------------------------------------------------------------ horizontal bars
// rows: [{label, value, color?, note?, onClick?}]
export function hbar(host, { rows, valueFmt = fmt, color = S[0], max, labelWidth = 170, rowH = 22, tipFn }) {
  if (!rows.length) { host.innerHTML = '<div class="empty">no data for this selection</div>'; return; }
  const { W } = frame(host, 0);
  const H = rows.length * rowH + 6;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img' }, host);
  const vmax = max ?? (Math.max(...rows.map((r) => r.value), 0) || 1);
  const x0 = labelWidth, x1 = W - 64;
  rows.forEach((r, i) => {
    const y = i * rowH + 3, w = Math.max(1.5, ((x1 - x0) * Math.abs(r.value)) / vmax);
    const g = el('g', {}, svg);
    const lab = el('text', { class: 'lab', x: x0 - 8, y: y + rowH / 2 + 3.5, 'text-anchor': 'end' }, g);
    lab.textContent = r.label.length > 30 ? r.label.slice(0, 29) + '…' : r.label;
    el('rect', { x: x0, y: y + 3, width: w, height: rowH - 8, rx: 2, fill: r.color || color }, g);
    el('text', { class: 'vlabel', x: x0 + w + 6, y: y + rowH / 2 + 3.5 }, g).textContent = valueFmt(r.value);
    const hit = el('rect', { class: 'hit', x: 0, y, width: W, height: rowH }, g);
    hit.addEventListener('mousemove', (ev) => tip(tipFn ? tipFn(r) : `<div class="tk">${r.label}</div><b>${valueFmt(r.value)}</b>${r.note ? '<br>' + r.note : ''}`, ev));
    hit.addEventListener('mouseleave', () => tip(null));
    if (r.onClick) { hit.style.cursor = 'pointer'; hit.addEventListener('click', r.onClick); }
  });
}

// ------------------------------------------------------------------ vertical columns (hour / weekday / deciles)
// series: [{name, color, values: [..]}] grouped side by side; labels: x labels
export function columns(host, { labels, series, height = 200, yFmt = fmt, yTitle, xTitle, tipFn, refLine }) {
  const { W, H } = frame(host, height);
  legend(host, series);
  const m = { l: 52, r: 10, t: 10, b: xTitle || yTitle ? 38 : 24 };
  const vals = series.flatMap((s) => s.values).filter((v) => v != null);
  const yt = niceTicks(0, Math.max(...vals, refLine?.y || 0, 1e-9), 4), y1 = yt[yt.length - 1];
  const Y = (v) => H - m.b - (v / y1) * (H - m.t - m.b);
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img' }, host);
  const g = el('g', { class: 'grid' }, svg), ax = el('g', { class: 'axis' }, svg);
  for (const t of yt) { el('line', { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t) }, g); el('text', { x: m.l - 8, y: Y(t) + 3.5, 'text-anchor': 'end' }, ax).textContent = yFmt(t); }
  const bw = (W - m.l - m.r) / labels.length, gap = 2, inner = (bw - 2 * gap) / series.length;
  labels.forEach((lab, i) => {
    const x = m.l + i * bw;
    series.forEach((s, j) => {
      const v = s.values[i]; if (v == null) return;
      const h = Math.max(0, Y(0) - Y(v));
      el('rect', { x: x + gap + j * inner + (series.length > 1 ? 1 : 0), y: Y(v), width: Math.max(1, inner - (series.length > 1 ? 2 : 0)), height: h, rx: Math.min(2, inner / 4), fill: s.color }, svg);
    });
    const every = Math.ceil(labels.length / Math.max(2, Math.floor((W - m.l) / 34)));
    if (i % every === 0) el('text', { x: x + bw / 2, y: H - m.b + 15, 'text-anchor': 'middle' }, ax).textContent = lab;
    const hit = el('rect', { class: 'hit', x, y: m.t, width: bw, height: H - m.t - m.b }, svg);
    hit.addEventListener('mousemove', (ev) => tip(tipFn ? tipFn(i) : `<div class="tk">${lab}</div>` + series.map((s) => `${sw(s.color)}${s.name}: <b>${yFmt(s.values[i])}</b>`).join('<br>'), ev));
    hit.addEventListener('mouseleave', () => tip(null));
  });
  el('line', { class: 'base', x1: m.l, x2: W - m.r, y1: Y(0), y2: Y(0) }, svg);
  if (refLine) { el('line', { x1: m.l, x2: W - m.r, y1: Y(refLine.y), y2: Y(refLine.y), stroke: 'var(--text-tertiary)', 'stroke-dasharray': '4 4' }, svg); el('text', { class: 'vlabel', x: W - m.r, y: Y(refLine.y) - 5, 'text-anchor': 'end' }, svg).textContent = refLine.label; }
  if (xTitle) el('text', { class: 'vlabel', x: W - m.r, y: H - 4, 'text-anchor': 'end' }, svg).textContent = xTitle;
  if (yTitle) el('text', { class: 'vlabel', x: m.l, y: H - 4 }, svg).textContent = '↑ ' + yTitle;
}

// ------------------------------------------------------------------ canvas map
// layers: [{kind:'lines', paths:[[ [lon,lat],... ]], color, width, alpha} | {kind:'points', pts:[[lon,lat,v?]], color, r, alpha, colorFn}]
export function mapView(host, { layers, bounds, legendHtml, onHover }) {
  host.innerHTML = ''; host.classList.add('map');
  const cv = document.createElement('canvas'); host.appendChild(cv);
  if (legendHtml) { const lg = document.createElement('div'); lg.className = 'mlegend'; lg.innerHTML = legendHtml; host.appendChild(lg); }
  const ctx = cv.getContext('2d');
  let [lo0, la0, lo1, la1] = bounds;
  const kx = Math.cos(((la0 + la1) / 2) * Math.PI / 180);
  let view = null;
  function fit() {
    const w = host.clientWidth, h = host.clientHeight;
    const sx = w / ((lo1 - lo0) * kx), sy = h / (la1 - la0), s = Math.min(sx, sy) * 0.94;
    view = { s, cx: (lo0 + lo1) / 2, cy: (la0 + la1) / 2 };
  }
  const P = (lon, lat, w, h) => [w / 2 + (lon - view.cx) * kx * view.s, h / 2 - (lat - view.cy) * view.s];
  function draw() {
    const dpr = devicePixelRatio || 1, w = host.clientWidth, h = host.clientHeight;
    cv.width = w * dpr; cv.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    for (const L of layers) {
      if (L.hidden) continue;
      ctx.globalAlpha = L.alpha ?? 1;
      if (L.kind === 'lines') {
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        const items = L.items || L.paths.map((p) => ({ path: p }));
        for (const it of items) {
          ctx.strokeStyle = it.color || L.color; ctx.lineWidth = (it.width || L.width || 1) * (L.scaleWidth ? Math.max(1, Math.sqrt(view.s / 900)) : 1);
          ctx.beginPath();
          it.path.forEach((q, i) => { const [x, y] = P(q[0], q[1], w, h); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
          ctx.stroke();
        }
      } else if (L.kind === 'points') {
        const r = L.r || 1.6;
        for (const q of L.pts) {
          const [x, y] = P(q[0], q[1], w, h); if (x < -5 || y < -5 || x > w + 5 || y > h + 5) continue;
          ctx.fillStyle = L.colorFn ? L.colorFn(q) : L.color;
          ctx.fillRect(x - r / 2, y - r / 2, r, r);
        }
      }
    }
    ctx.globalAlpha = 1;
  }
  fit(); draw();
  let drag = null;
  cv.addEventListener('mousedown', (e) => { drag = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy }; });
  addEventListener('mouseup', () => { drag = null; });
  cv.addEventListener('mousemove', (e) => {
    if (drag) { view.cx = drag.cx - (e.clientX - drag.x) / (kx * view.s); view.cy = drag.cy + (e.clientY - drag.y) / view.s; draw(); return; }
    if (onHover) {
      const r = cv.getBoundingClientRect(), w = host.clientWidth, h = host.clientHeight;
      const lon = view.cx + (e.clientX - r.left - w / 2) / (kx * view.s), lat = view.cy - (e.clientY - r.top - h / 2) / view.s;
      const html = onHover(lon, lat, 8 / view.s); tip(html, e);
    }
  });
  cv.addEventListener('mouseleave', () => tip(null));
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = cv.getBoundingClientRect(), w = host.clientWidth, h = host.clientHeight;
    const mx = e.clientX - r.left - w / 2, my = e.clientY - r.top - h / 2;
    const lon = view.cx + mx / (kx * view.s), lat = view.cy - my / view.s;
    view.s *= e.deltaY < 0 ? 1.25 : 0.8;
    view.cx = lon - mx / (kx * view.s); view.cy = lat + my / view.s; draw();
  }, { passive: false });
  new ResizeObserver(() => { draw(); }).observe(host);
  return { redraw: draw, reset: () => { fit(); draw(); } };
}
