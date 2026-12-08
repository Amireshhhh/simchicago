// SVG charts (docs/TERMINAL_DESIGN.md 6): line (crosshair), columns, horizontal bars, heat grid, table.
// Every chart is drawn from the panel's data; each has a table view built from the same rows.
import { esc } from './receipts.js';

const NS = 'http://www.w3.org/2000/svg';
export const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function fmt(v, f) {
  if (v == null || Number.isNaN(v)) return '–';
  if (f === 'pct') return (v * 100).toFixed(1) + '%';
  const a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 1 : 2) + 'M';
  if (a >= 1e4) return Math.round(v / 1e3).toLocaleString('en-US') + 'k';
  if (Number.isInteger(v)) return v.toLocaleString('en-US');
  return v.toLocaleString('en-US', { maximumFractionDigits: a < 10 ? 2 : 1 });
}
export const full = (v) => (v == null ? '–' : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 3 }) : String(v));
export const monthLabel = (ym) => (/^\d{4}-\d{2}$/.test(ym) ? `${MON[+ym.slice(5) - 1]} ${ym.slice(0, 4)}` : String(ym));
export const pct = (x) => (x == null ? 'n/a' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`);

let tipEl;
export function tip(html, ev) {
  if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'tip'; tipEl.setAttribute('role', 'tooltip'); document.body.append(tipEl); }
  if (html == null) { tipEl.hidden = true; return; }
  tipEl.hidden = false;
  tipEl.innerHTML = html;
  const r = tipEl.getBoundingClientRect();
  const x = Math.min(ev.clientX + 12, innerWidth - r.width - 8), y = Math.min(ev.clientY + 12, innerHeight - r.height - 8);
  tipEl.style.left = `${Math.max(8, x)}px`; tipEl.style.top = `${Math.max(8, y)}px`;
}
addEventListener('keydown', (e) => { if (e.key === 'Escape') tip(null); });

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.append(e);
  return e;
}
export function ticks(lo, hi, n = 4) {
  if (hi <= lo) hi = lo + 1;
  const step0 = (hi - lo) / n, p = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= step0);
  const out = [];   // the first tick is at or below lo and the last at or above hi, so no value is drawn outside the axis
  const end = Math.ceil(hi / step - 1e-9) * step;
  for (let v = Math.floor(lo / step + 1e-9) * step; v <= end + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}
/** the height left in host after what is already in it (a legend), within 110..260; d where host has no size yet */
export function fit(host, d) {
  const used = [...host.children].reduce((a, c) => a + c.getBoundingClientRect().height, 0);
  const free = host.clientHeight ? host.clientHeight - used - 10 : d;
  return Math.max(110, Math.min(260, Math.floor(free)));
}
function svg(host, h) {
  const w = Math.max(240, host.clientWidth || 480);
  const s = el('svg', { class: 'chart', viewBox: `0 0 ${w} ${h}`, height: h, role: 'img' });
  host.append(s);
  return [s, w];
}
function legend(host, series) {
  if (series.length < 2) return;
  const d = document.createElement('div');
  d.className = 'legend';
  d.innerHTML = series.map((s, i) => `<span><i style="background:${SERIES[i]}"></i>${esc(s.name)}</span>`).join('');
  host.append(d);
}

/** data {x: [...], series: [{name, values}]} */
/* every how many x values to label: each label needs its width (about 7 px per character at the axis size)
   plus 12 px of space between neighbours */
export function labelStep(labels, plotWidth) {
  const wid = Math.max(4, ...labels.map((l) => l.length)) * 7 + 12;
  const n = labels.length;
  if (n < 2) return 1;
  return Math.max(1, Math.ceil((wid * (n - 1)) / Math.max(1, plotWidth)));   // gap between labelled points >= wid
}

/* in the browser, measure the drawn labels and remove any that touch the last one kept */
function dropOverlaps(texts) {
  if (!texts.length || typeof texts[0].getBBox !== 'function') return;
  let last = null;
  for (const t of texts) {
    let b;
    try { b = t.getBBox(); } catch { return; }
    if (last && b.x < last.x + last.width + 4) t.remove(); else last = b;
  }
}

export function line(host, data, { units = '', height, format } = {}) {
  const { x, series } = data;
  legend(host, series);
  height ??= fit(host, 180);
  const [s, w] = svg(host, height);
  s.setAttribute('aria-label', `line chart, ${series.map((q) => q.name).join(' and ')}, ${units}`);
  const m = { l: 44, r: 12 + Math.min(110, 7 * Math.max(...series.map((q) => q.name.length))), t: 8, b: 20 };
  const all = series.flatMap((q) => q.values).filter((v) => v != null);
  const yt = ticks(Math.min(0, ...all), Math.max(...all));
  const y0 = yt[0], y1 = yt[yt.length - 1];
  const X = (i) => m.l + (x.length < 2 ? 0 : (i * (w - m.l - m.r)) / (x.length - 1));
  const Y = (v) => height - m.b - ((v - y0) / (y1 - y0 || 1)) * (height - m.t - m.b);
  const g = el('g', { class: 'axis' }, s);
  for (const v of yt) { el('line', { class: 'gridl', x1: m.l, x2: w - m.r, y1: Y(v), y2: Y(v) }, g); el('text', { x: m.l - 6, y: Y(v) + 4, 'text-anchor': 'end' }, g).textContent = fmt(v, format); }
  const lab = (v) => (/^\d{4}-\d{2}$/.test(v) ? monthLabel(v) : String(v));
  const every = labelStep(x.map(lab), w - m.l - m.r);
  const placed = [];
  x.forEach((v, i) => {
    if (i % every !== 0) return;
    const anchor = i === 0 ? 'start' : i + every >= x.length && i === x.length - 1 ? 'end' : 'middle';
    const t = el('text', { x: X(i), y: height - 4, 'text-anchor': anchor }, g);
    t.textContent = lab(v);
    placed.push(t);
  });
  dropOverlaps(placed);
  series.forEach((q, k) => {
    const pts = q.values.map((v, i) => (v == null ? null : `${X(i).toFixed(1)},${Y(v).toFixed(1)}`));
    const d = pts.reduce((a, p) => (p ? a + (a.endsWith('|') || !a ? 'M' : 'L') + p : a + '|'), '').replace(/\|/g, '');
    el('path', { d, fill: 'none', stroke: SERIES[k], 'stroke-width': 2, 'stroke-linejoin': 'round' }, s);
    const li = q.values.length - 1;
    if (q.values[li] != null && series.length > 1) el('text', { class: 'dl', x: X(li) + 4, y: Y(q.values[li]) + 4 }, s).textContent = q.name;
  });
  const xh = el('line', { class: 'xh', y1: m.t, y2: height - m.b, visibility: 'hidden' }, s);
  const dots = series.map((q, k) => el('circle', { r: 3, fill: SERIES[k], visibility: 'hidden' }, s));
  const hit = el('rect', { x: m.l, y: m.t, width: w - m.l - m.r, height: height - m.t - m.b, fill: 'transparent' }, s);
  const move = (ev) => {
    const r = s.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * w;
    const i = Math.max(0, Math.min(x.length - 1, Math.round(((px - m.l) / (w - m.l - m.r)) * (x.length - 1))));
    xh.setAttribute('x1', X(i)); xh.setAttribute('x2', X(i)); xh.setAttribute('visibility', 'visible');
    series.forEach((q, k) => { const v = q.values[i]; dots[k].setAttribute('visibility', v == null ? 'hidden' : 'visible'); if (v != null) { dots[k].setAttribute('cx', X(i)); dots[k].setAttribute('cy', Y(v)); } });
    tip(`<b>${esc(monthLabel(x[i]))}</b><br>${series.map((q, k) => `<span style="color:${SERIES[k]}">●</span> ${esc(q.name)}: <b>${full(q.values[i])}</b>`).join('<br>')}<br><span class="units">${esc(units)}</span>`, ev);
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerleave', () => { tip(null); xh.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); });
}

export function columns(host, data, { units = '', height, format } = {}) {
  const { x, series } = data;
  height ??= fit(host, 170);
  const vals = series[0].values;
  const [s, w] = svg(host, height);
  s.setAttribute('aria-label', `column chart, ${series[0].name}, ${units}`);
  const m = { l: 44, r: 8, t: 8, b: 20 };
  const yt = ticks(Math.min(0, ...vals), Math.max(...vals));
  const y0 = yt[0], y1 = yt[yt.length - 1];
  const Y = (v) => height - m.b - ((v - y0) / (y1 - y0 || 1)) * (height - m.t - m.b);
  const bw = (w - m.l - m.r) / x.length;
  const g = el('g', { class: 'axis' }, s);
  for (const v of yt) { el('line', { class: 'gridl', x1: m.l, x2: w - m.r, y1: Y(v), y2: Y(v) }, g); el('text', { x: m.l - 6, y: Y(v) + 4, 'text-anchor': 'end' }, g).textContent = fmt(v, format); }
  const every = Math.max(1, Math.ceil(x.length / Math.max(2, Math.floor((w - m.l - m.r) / 70))));
  x.forEach((lab, i) => {
    const v = vals[i] ?? 0;
    const r = el('rect', { x: m.l + i * bw + 1, width: Math.max(1, bw - 2), y: Math.min(Y(v), Y(0)), height: Math.abs(Y(0) - Y(v)), fill: SERIES[0], rx: 2 }, s);
    r.addEventListener('pointermove', (ev) => tip(`<b>${esc(monthLabel(lab))}</b><br>${esc(series[0].name)}: <b>${full(vals[i])}</b><br><span class="units">${esc(units)}</span>`, ev));
    r.addEventListener('pointerleave', () => tip(null));
    if (i % every === 0) el('text', { x: i === 0 ? m.l : m.l + i * bw + bw / 2, y: height - 4, 'text-anchor': i === 0 ? 'start' : 'middle' }, g).textContent = monthLabel(lab);
  });
}

/** data {rows: [{label, value, ...}]} */
export function hbar(host, data, { units = '', format, max = 12 } = {}) {
  const rows = data.rows.filter((r) => r.value != null).slice(0, max);
  const rowH = 22, labelW = Math.min(200, Math.max(80, ...rows.map((r) => String(r.label).length * 6.4)));
  const h = rows.length * rowH + 4;
  const [s, w] = svg(host, h);
  s.setAttribute('aria-label', `bar chart, ${units}`);
  const vmax = Math.max(...rows.map((r) => r.value), 0) || 1;
  const valW = 64, bwMax = Math.max(40, w - labelW - valW - 8);
  rows.forEach((r, i) => {
    const y = i * rowH + 2;
    const lab = String(r.label);
    const t = el('text', { class: 'lab', x: labelW - 6, y: y + 14, 'text-anchor': 'end' }, s);
    t.textContent = lab.length > labelW / 6.4 ? lab.slice(0, Math.floor(labelW / 6.4) - 1) + '…' : lab;
    const bar = el('rect', { x: labelW, y: y + 3, height: rowH - 8, width: Math.max(1, (r.value / vmax) * bwMax), fill: SERIES[0], rx: 2 }, s);
    el('text', { class: 'dl', x: labelW + Math.max(1, (r.value / vmax) * bwMax) + 4, y: y + 14 }, s).textContent = fmt(r.value, format);
    const extra = Object.entries(r).filter(([k]) => !['label', 'value', 'id'].includes(k)).map(([k, v]) => `${esc(k.replace(/_/g, ' '))}: ${esc(full(v))}`).join('<br>');
    for (const n of [bar, t]) {
      n.addEventListener('pointermove', (ev) => tip(`<b>${esc(lab)}</b><br>${full(r.value)} <span class="units">${esc(units)}</span>${extra ? '<br>' + extra : ''}`, ev));
      n.addEventListener('pointerleave', () => tip(null));
    }
  });
}

/** data {rows: [weekday names], cols: [0..23], values: [[...]]} */
/** Four equal-width classes over [min, max]; ranges[q] = [smallest, largest] value in class q (null when empty). */
export function heatBins(flat) {
  const lo = Math.min(...flat), hi = Math.max(...flat);
  const bin = (v) => (hi === lo ? 0 : Math.min(3, Math.floor(((v - lo) / (hi - lo)) * 4)));
  const ranges = [0, 1, 2, 3].map(() => [null, null]);
  for (const v of flat) { const r = ranges[bin(v)]; r[0] = r[0] == null ? v : Math.min(r[0], v); r[1] = r[1] == null ? v : Math.max(r[1], v); }
  return { bin, ranges };
}

export function heat(host, data, { units = '' } = {}) {
  const { rows, cols, values } = data;
  const lw = 34, top = 14;
  const w0 = Math.max(240, host.clientWidth || 480);
  const cw = (w0 - lw) / cols.length, ch = Math.min(18, cw);
  const h = top + rows.length * ch + 4;
  const [s] = svg(host, h);
  s.setAttribute('aria-label', `heat grid, ${units}, by weekday and hour`);
  const flat = values.flat();
  const bins = heatBins(flat);
  const steps = ['var(--seq1)', 'var(--seq2)', 'var(--seq3)', 'var(--seq4)'];
  cols.forEach((c, j) => { if (j % 3 === 0) el('text', { class: 'lab', x: lw + j * cw + cw / 2, y: 10, 'text-anchor': 'middle' }, s).textContent = String(c).padStart(2, '0'); });
  rows.forEach((r, i) => {
    el('text', { class: 'lab', x: lw - 4, y: top + i * ch + ch * 0.7, 'text-anchor': 'end' }, s).textContent = String(r).slice(0, 3);
    cols.forEach((c, j) => {
      const v = values[i][j];
      const k = bins.bin(v);
      const rc = el('rect', { x: lw + j * cw + 0.5, y: top + i * ch + 0.5, width: cw - 1, height: ch - 1, fill: steps[k] }, s);
      rc.addEventListener('pointermove', (ev) => tip(`<b>${esc(r)} ${String(c).padStart(2, '0')}:00</b><br>${full(v)} <span class="units">${esc(units)}</span>`, ev));
      rc.addEventListener('pointerleave', () => tip(null));
    });
  });
  const lg = document.createElement('div');
  lg.className = 'lg';
  // each class labelled with the smallest and largest value it actually holds (no invented fractional edges)
  lg.innerHTML = bins.ranges.map(([a, b], q) => (a == null ? '' : `<i style="background:${steps[q]}"></i>${fmt(a)}${a === b ? '' : `–${fmt(b)}`}`)).filter(Boolean).join(' ') + ` <span>${esc(units)}</span>`;
  host.append(lg);
}

/** Rows of any panel as [headers, rows] for the table view. */
export function tableRows(kind, data) {
  if (!data) return [[], []];
  if (kind === 'line' || kind === 'columns') return [['month', ...data.series.map((s) => s.name)], data.x.map((m, i) => [m, ...data.series.map((s) => s.values[i])])];
  if (kind === 'heat') return [['weekday', ...data.cols.map((c) => `${String(c).padStart(2, '0')}h`)], data.rows.map((r, i) => [r, ...data.values[i]])];
  const rows = data.rows || [];
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => !['prereg', 'badge'].includes(k));
  return [keys, rows.map((r) => keys.map((k) => r[k]))];
}

export function table(host, headers, rows) {
  const t = document.createElement('table');
  t.className = 't';
  const isNum = headers.map((_, j) => rows.length && rows.every((r) => r[j] == null || typeof r[j] === 'number'));
  let sortJ = -1, dir = 1;
  const draw = () => {
    const rs = sortJ < 0 ? rows : [...rows].sort((a, b) => ((a[sortJ] ?? -Infinity) > (b[sortJ] ?? -Infinity) ? dir : -dir));
    t.innerHTML = `<thead><tr>${headers.map((h, j) => `<th scope="col" class="${isNum[j] ? 'n' : ''}" tabindex="0" aria-sort="${j === sortJ ? (dir > 0 ? 'ascending' : 'descending') : 'none'}">${esc(String(h).replace(/_/g, ' '))}</th>`).join('')}</tr></thead>` +
      `<tbody>${rs.map((r) => `<tr>${r.map((v, j) => `<td class="${isNum[j] ? 'n' : ''}">${esc(full(v))}</td>`).join('')}</tr>`).join('')}</tbody>`;
    t.querySelectorAll('th').forEach((th, j) => {
      const act = () => { dir = sortJ === j ? -dir : 1; sortJ = j; draw(); };
      th.onclick = act; th.onkeydown = (e) => { if (e.key === 'Enter') act(); };
    });
  };
  draw();
  host.append(t);
}
