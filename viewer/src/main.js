import { renderFindings } from './findings.js';
import * as THREE from 'three';
import { KINDS, sunPosition, clockLabel, utcMs, utmForward, parseFootprint, REL_METRICS, localToLonLat, stopDistances, patternPosition, offsetAt, bandForHour } from './core.js';
import { createScene, sunVector } from './scene.js';
import { createCity } from './city.js';
import { createAgents, ACT_COLOR, MODE_COLOR } from './agents.js';
import { createIncidents, createFlows } from './overlays.js';
import { renderLab } from './lab.js';
import { createTransit } from './transit.js';
import { renderInsights } from './insights.js';
import { renderOverview } from './overview.js';
import { renderData } from './datapage.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } };
const LAT = 41.8781, LON = -87.6298, UTC_OFFSET_H = -5;   // Chicago, CDT (daylight time runs to 1 Nov 2020)
const LABOR = ['employed', 'unemployed', 'not in labour force'];
const EDU = ['less than high school', 'high school', 'some college', "associate's", "bachelor's", 'graduate/professional'];
const INC = ['< $25k', '$25–50k', '$50–75k', '$75–100k', '$100–150k', '$150k+'];
const FIRST = ['Ana', 'Ben', 'Cleo', 'Dev', 'Elena', 'Femi', 'Gus', 'Hana', 'Ivo', 'June', 'Kofi', 'Lina', 'Marco', 'Nia', 'Omar', 'Pia', 'Quinn', 'Rosa', 'Sam', 'Tara', 'Uri', 'Vera', 'Wes', 'Xena', 'Yuki', 'Zane'];
const fmtInt = v => Math.round(v).toLocaleString('en-US');

// ------------------------------------------------------------------------------------------ load
const boot = (msg, frac) => { $('#bootmsg').textContent = msg; if (frac !== undefined) $('#bootbar').style.width = `${Math.round(frac * 100)}%`; };
async function loadData() {
  const res = await fetch('data/run.json');
  if (!res.ok) throw new Error(`HTTP ${res.status} loading data/run.json`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body || !total) return res.json();
  const reader = res.body.getReader(); const chunks = []; let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; boot(`Loading the city… ${(got / 1e6).toFixed(1)} MB`, 0.1 + 0.6 * got / total); }
  const buf = new Uint8Array(got); let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
  return JSON.parse(new TextDecoder().decode(buf));
}
let D;
try { boot('Loading the city…', 0.05); D = await loadData(); }
catch (e) { boot(`Could not load the simulation export (data/run.json): ${e.message}. Run "python -m simchi.cli demo" and serve viewer/dist.`); throw e; }

// ------------------------------------------------------------------------------------------ world
boot('Raising the skyline…', 0.75);
const S = createScene($('#gl'));
const { scene, camera, controls, renderer, composer } = S;
let quality = store('simchi-quality') || 'medium';
$('#quality').value = quality;
S.applyQuality(quality);
const city = createCity(scene, D);
let nBuildings = city.buildBuildings({ low: 9000, medium: 26000, high: 60000 }[quality]);
boot('Waking up the residents…', 0.88);
const agents = createAgents(scene, D);
const incidents = createIncidents(scene, D);
const flows = createFlows(scene, D);
const areaByNum = Object.fromEntries(D.areas.map(a => [a.num, a]));
const TOTAL = D.meta.n_days * 1440;
const radius = D.meta.config.safety.radius_m;

camera.position.set(9000, 15000, 21000);
controls.target.set(2500, 0, -2500);
controls.update();

// ------------------------------------------------------------------------------------------ state
let simT = Math.min(TOTAL - 1, 17 * 60 + 30), playing = false, speed = 10, selected = -1, selectedArea = null;
const opts = { trails: true, speed, night: 0 };
const scrub = $('#scrub'); scrub.max = TOTAL - 1;
const setTime = t => { simT = Math.max(0, Math.min(TOTAL - 1, t)); scrub.value = simT; };
setTime(simT);

// ------------------------------------------------------------------------------------------ labels
const labelsEl = $('#labels');
const areaLabels = D.areas.map(a => { const el = document.createElement('div'); el.className = 'lbl'; el.textContent = a.name; labelsEl.appendChild(el); return { el, x: a.c[0], z: a.c[1], y: 20 }; });
const lmLabels = D.landmarks.map(L => { const el = document.createElement('div'); el.className = 'lbl lm'; el.textContent = L.name; labelsEl.appendChild(el); return { el, x: L.pos[0], z: L.pos[1], y: L.h + 25, near: 9000 }; });
const incLabelPool = [];
const v3 = new THREE.Vector3();
function place(lab, maxDist) {
  v3.set(lab.x, lab.y, lab.z);
  const dist = camera.position.distanceTo(v3);
  v3.project(camera);
  const vis = v3.z < 1 && Math.abs(v3.x) < 1.05 && Math.abs(v3.y) < 1.05 && dist < maxDist;
  lab.el.style.display = vis ? '' : 'none';
  if (vis) lab.el.style.transform = `translate(${(v3.x + 1) / 2 * innerWidth}px, ${(1 - v3.y) / 2 * innerHeight}px) translate(-50%, -50%)`;
  return vis;
}
function updateLabels(live) {
  const show = $('#lyrLabels').checked;
  const camDist = camera.position.distanceTo(controls.target);
  // hide area names that collide on screen (larger areas first)
  const taken = [];
  for (const L of areaLabels) {
    if (!show || camDist > 42000) { L.el.style.display = 'none'; continue; }
    if (!place(L, 60000)) continue;
    const r = L.el.getBoundingClientRect();
    if (taken.some(q => !(r.right < q.left || r.left > q.right || r.bottom < q.top || r.top > q.bottom))) { L.el.style.display = 'none'; continue; }
    taken.push(r);
  }
  for (const L of lmLabels) place(L, L.near);
  while (incLabelPool.length < live.length) { const el = document.createElement('div'); el.className = 'lbl inc'; labelsEl.appendChild(el); incLabelPool.push({ el, x: 0, y: 0, z: 0 }); }
  incLabelPool.forEach((L, i) => {
    const inc = live[i];
    if (!inc || !$('#lyrIncidents').checked) { L.el.style.display = 'none'; return; }
    L.x = inc.pos[0]; L.z = inc.pos[1]; L.y = 60;
    L.el.className = `lbl inc ${inc.label}`;
    L.el.textContent = inc.label === 'observed' ? 'Recorded carjacking (CPD)' : 'Simulated incident';
    place(L, 40000);
  });
}

// ------------------------------------------------------------------------------------------ lenses
const ramp = (stops, f) => { const n = stops.length - 1, i = Math.min(n - 1, Math.floor(f * n)); return new THREE.Color(stops[i]).lerp(new THREE.Color(stops[i + 1]), f * n - i); };
function safetyByArea() {
  const day = Math.floor(simT / 1440), byArea = {}, w = {};
  D.agents.forEach((a, i) => { const s = D.safety[i][Math.min(day + 1, D.safety[i].length - 1)]; byArea[a.area] = (byArea[a.area] || 0) + s * a.weight; w[a.area] = (w[a.area] || 0) + a.weight; });
  for (const k in byArea) byArea[k] /= w[k];
  return byArea;
}
const LENSES = {
  none: null,
  income: { label: 'Median household income, ACS 2015–19', prov: 'observed', v: a => a.stats.median_income, stops: ['#1a2b45', '#3f7aa8', '#bfe6ff'], fmt: v => '$' + fmtInt(v) },
  transit: { label: 'Commuters using transit, ACS 2015–19', prov: 'observed', v: a => a.stats.transit_share, stops: ['#1a2b45', '#2f8f9d', '#b6f2e3'], fmt: v => (v * 100).toFixed(0) + '%' },
  commute: { label: 'Mean commute time, ACS 2015–19', prov: 'observed', v: a => a.stats.mean_commute_min, stops: ['#1a2b45', '#8a5bd6', '#ffb6f0'], fmt: v => v.toFixed(0) + ' min' },
  jobs: { label: 'Jobs per km², LEHD', prov: 'observed', v: a => Math.log10(1 + a.stats.jobs / a.stats.area_km2), stops: ['#1a2b45', '#d08a2e', '#fff0b0'], fmt: v => fmtInt(10 ** v - 1) },
  safety: { label: 'Mean perceived safety of residents (simulated, hypothesis)', prov: 'simulated', v: a => safetyByArea()[a.num] ?? null, stops: ['#ff4d6d', '#ffbe55', '#7fe0a8'], fmt: v => v.toFixed(3) },
  incidents: { label: 'Recorded carjackings in the simulated week (CPD)', prov: 'observed', v: a => D.incidents.filter(i => i.label === 'observed' && i.area === a.num).length, stops: ['#1a2b45', '#5fd4ff', '#ffffff'], fmt: v => v + ' records' },
};
let lens = 'none', lensDay = -1;
function applyLens() {
  const L = LENSES[lens];
  if (!L) { city.areaFill.forEach(f => { f.material.opacity = 0; }); legend(); return; }
  const vals = D.areas.map(a => L.v(a)).filter(v => v !== null && Number.isFinite(v));
  const lo = Math.min(...vals), hi = Math.max(...vals);
  for (const a of D.areas) {
    const v = L.v(a), f = city.areaFill.get(a.num);
    if (v === null || !Number.isFinite(v)) { f.material.opacity = 0; continue; }
    f.material.color.copy(ramp(L.stops, (v - lo) / (hi - lo || 1)));
    f.material.opacity = 0.62;
  }
  legend(lo, hi);
}
function legend(lo, hi) {
  const L = LENSES[lens];
  let h = '';
  for (const [k, c] of [['work', ACT_COLOR.work], ['school', ACT_COLOR.school], ['shop', ACT_COLOR.shop], ['social', ACT_COLOR.social], ['leisure', ACT_COLOR.leisure], ['errand', ACT_COLOR.errand]]) h += `<div class="row"><span class="sw" style="background:${c};color:${c}"></span>${k === 'social' ? 'Visiting friends' : k[0].toUpperCase() + k.slice(1)}</div>`;
  h += `<div class="row"><span class="sw" style="background:${MODE_COLOR.car};color:${MODE_COLOR.car}"></span>Driving <span class="sw" style="background:${MODE_COLOR.transit};color:${MODE_COLOR.transit};margin-left:8px"></span>Transit <span class="sw" style="background:${MODE_COLOR.walk};color:${MODE_COLOR.walk};margin-left:8px"></span>Walking</div>`;
  h += `<div class="row"><span class="sw ring" style="color:#5fd4ff"></span>Recorded incident (observed)</div><div class="row"><span class="sw ring" style="color:#ff7eb6"></span>Simulated incident</div>`;
  if (L) h += `<div style="margin-top:8px">${esc(L.label)} <span class="tag ${L.prov}">${L.prov}</span></div><div class="ramp" style="background:linear-gradient(90deg,${L.stops.join(',')})"></div><div class="ramp-labels"><span>${L.fmt(lo)}</span><span>${L.fmt(hi)}</span></div>`;
  h += `<div class="note">${fmtInt(D.meta.n_persons)} synthetic residents stand for ${fmtInt(D.meta.represented_population)} people. People at home are indoors and not drawn. Buildings are procedural unless you load real footprints.</div>`;
  $('#legend').innerHTML = `<button class="ghost small" id="legendToggle" aria-expanded="${!legendCollapsed}">Legend</button>${legendCollapsed ? '' : `<div style="margin-top:8px">${h}</div>`}`;
  $('#legendToggle').onclick = () => { legendCollapsed = !legendCollapsed; store('simchi-legend-collapsed', legendCollapsed); legend(lastLo, lastHi); };
  lastLo = lo; lastHi = hi;
}
let legendCollapsed = store('simchi-legend-collapsed') ?? true, lastLo, lastHi;
$('#lens').onchange = e => { lens = e.target.value; lensDay = -1; applyLens(); };

// ------------------------------------------------------------------------------------------ ribbon
const daysEl = $('#ribbonDays'), ticksEl = $('#ribbonTicks');
for (let d = 0; d < D.meta.n_days; d++) { const el = document.createElement('div'); el.style.left = `${d / D.meta.n_days * 100}%`; el.textContent = clockLabel(D.meta.start_date, d * 1440).split(',')[0]; daysEl.appendChild(el); }
for (const inc of D.incidents) { const el = document.createElement('i'); el.className = inc.label; el.style.left = `${inc.t / TOTAL * 100}%`; el.title = inc.label === 'observed' ? 'Recorded carjacking (CPD)' : 'Simulated incident'; ticksEl.appendChild(el); }
function drawRibbon() {
  const cv = $('#ribbonSky'), w = cv.clientWidth, h = cv.clientHeight;
  cv.width = w * devicePixelRatio; cv.height = h * devicePixelRatio;
  const ctx = cv.getContext('2d');
  for (let x = 0; x < cv.width; x++) {
    const t = x / cv.width * TOTAL;
    const el = sunPosition(utcMs(D.meta.start_date, t, UTC_OFFSET_H), LAT, LON).elevation;
    const day = THREE.MathUtils.smoothstep(el, -0.12, 0.2), dusk = Math.exp(-((el - 0.02) ** 2) / 0.01);
    const c = new THREE.Color('#0a1530').lerp(new THREE.Color('#3f74b8'), day).lerp(new THREE.Color('#e08a5a'), dusk * 0.55);
    ctx.fillStyle = `#${c.getHexString()}`; ctx.fillRect(x, 0, 1, cv.height);
  }
}
drawRibbon(); addEventListener('resize', drawRibbon);
scrub.oninput = () => { simT = +scrub.value; };

// ------------------------------------------------------------------------------------------ inspector
const nameOf = i => `${FIRST[i % FIRST.length]} ${String.fromCharCode(65 + (i * 7) % 26)}.`;
const evByPid = new Map();
for (const e of D.events) { if (!evByPid.has(e.pid)) evByPid.set(e.pid, []); evByPid.get(e.pid).push(e); }
function gantt(i, day) {
  const segs = agents.segs[i].filter(s => s[1] > day * 1440 && s[0] < (day + 1) * 1440);
  return `<div class="gantt">${segs.map(s => { const k = KINDS[s[2]]; const a = Math.max(s[0], day * 1440) - day * 1440, b = Math.min(s[1], (day + 1) * 1440) - day * 1440;
    const c = k === 'trip' ? MODE_COLOR[['', 'walk', 'car', 'transit', 'other'][s[7]]] : ACT_COLOR[k];
    return `<i style="left:${a / 14.4}%;width:${(b - a) / 14.4}%;background:${c};opacity:${k === 'home' ? 0.25 : 0.9}" title="${k}"></i>`; }).join('')}</div>
    <div class="gantt-axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>`;
}
function spark(values, color) {
  const W = 380, H = 60, lo = Math.min(...values) - 1e-4, hi = Math.max(...values) + 1e-4;
  const pts = values.map((v, k) => `${k / (values.length - 1) * W},${H - (v - lo) / (hi - lo) * (H - 8) - 4}`).join(' ');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2"/></svg><div class="gantt-axis"><span>${lo.toFixed(4)}</span><span>${hi.toFixed(4)}</span></div>`;
}
function renderAgent(i) {
  const a = D.agents[i], st = agents.state[i], day = Math.floor(simT / 1440);
  const ev = (evByPid.get(a.pid) || []).slice(-12).reverse();
  $('#inspectorBody').innerHTML = `<h2>${nameOf(i)} <span class="tag simulated">synthetic</span></h2>
    <p>${a.age}-year-old ${esc(a.role)} in ${esc(areaByNum[a.area].name)}; ${a.labor >= 0 ? LABOR[a.labor] : 'under 16'}${a.wfh ? ', works from home' : ''}${a.student ? ', in school' : ''}.</p>
    <p class="fine">Now: <b>${esc(st.kind === 'trip' ? `travelling by ${st.mode}` : st.kind)}</b></p>
    <h3>Today</h3>${gantt(i, day)}
    <h3>Profile</h3><dl class="kv">
      <dt>Household</dt><dd>${a.hh_size} people, income ${INC[a.income_bin]}</dd>
      <dt>Vehicles</dt><dd>${a.vehicles}</dd><dt>Tenure</dt><dd>${a.tenure === 0 ? 'owner' : 'renter'}</dd>
      <dt>Education</dt><dd>${a.edu >= 0 ? EDU[a.edu] : '–'}</dd>
      <dt>Commute</dt><dd>${a.commuter ? `${a.mode} to ${a.work_area === 78 ? 'outside Chicago' : esc(areaByNum[a.work_area]?.name)}` : '–'}</dd>
      <dt>Represents</dt><dd>${fmtInt(a.weight)} residents</dd></dl>
    <h3>Perceived safety <span class="tag hypothesis">hypothesis</span></h3>${spark(D.safety[i], '#ffbe55')}
    <h3>History</h3><ul class="history">${ev.length ? ev.map(e => `<li>Day ${e.day + 1}: ${esc(e.kind === 'exposure' ? `within ${Math.round(e.distance_m)} m of a ${e.incident_label === 'observed' ? 'recorded' : 'simulated'} incident` : e.kind === 'cancelled' ? `cancelled ${e.activity}` : e.kind === 'aftercare' ? 'aftercare after school' : e.kind)}</li>`).join('') : '<li>No notable events.</li>'}</ul>`;
}
function renderArea(num) {
  const a = areaByNum[num], s = a.stats;
  const residents = D.agents.filter(x => x.area === num);
  $('#inspectorBody').innerHTML = `<h2>${esc(a.name)}</h2><p class="fine">${esc(a.district)} · community area ${num} · <span class="tag observed">ACS / LEHD</span></p>
    <dl class="kv"><dt>Population</dt><dd>${fmtInt(s.population)}</dd><dt>Households</dt><dd>${fmtInt(s.households)}</dd><dt>Jobs located here</dt><dd>${fmtInt(s.jobs)}</dd>
    <dt>Median income</dt><dd>$${fmtInt(s.median_income)}</dd><dt>Commute by car / transit / walk</dt><dd>${(s.car_share * 100).toFixed(0)}% / ${(s.transit_share * 100).toFixed(0)}% / ${(s.walk_share * 100).toFixed(0)}%</dd>
    <dt>Mean commute</dt><dd>${s.mean_commute_min.toFixed(1)} min</dd><dt>Households without a car</dt><dd>${(s.no_vehicle_share * 100).toFixed(0)}%</dd><dt>Work from home</dt><dd>${(s.wfh_share * 100).toFixed(1)}%</dd></dl>
    <h3>Synthetic residents</h3><p>${residents.length} agents live here, standing for ${fmtInt(residents.reduce((t, x) => t + x.weight, 0))} people.</p>`;
}
function openInspector() { $('#inspector').classList.remove('hidden'); $('#timelines').classList.add('hidden'); $('#timelinesBtn').setAttribute('aria-expanded', 'false'); }
$('#closeInspector').onclick = () => { $('#inspector').classList.add('hidden'); selected = -1; selectedArea = null; agents.select(-1); };

// ------------------------------------------------------------------------------------------ timelines
function renderTimelines() {
  const runs = { 'This run': D.daily, ...Object.fromEntries(Object.entries(D.compare || {}).map(([k, v]) => [k, v.daily])) };
  const cols = ['#ffffff', '#5fd4ff', '#ffbe55', '#ff7eb6', '#7fe0a8'];
  const metrics = [['mean_evening_out_min', 'Minutes out after 18:00 per resident'], ['mean_out_of_home_min', 'Minutes out of home per resident'], ['mean_perceived_safety', 'Mean perceived safety (hypothesis)'], ['activities_cancelled', 'Evening activities cancelled (agents)'], ['agents_exposed', 'Agents within the exposure radius']];
  let h = `<h2>Alternate timelines</h2><p class="fine">Same residents and random numbers, different incident and response settings.</p><div>${Object.keys(runs).map((k, i) => `<span class="tag" style="color:${cols[i]};border-color:${cols[i]}">${esc(k)}</span>`).join('')}</div>`;
  for (const [m, label] of metrics) {
    const all = Object.values(runs).flat().map(d => d[m]);
    const lo = Math.min(...all), hi = Math.max(...all) + 1e-9, W = 380, H = 80;
    h += `<h3>${esc(label)}</h3><svg class="chart" viewBox="0 0 ${W} ${H}">`;
    Object.values(runs).forEach((d, i) => { h += `<polyline fill="none" stroke="${cols[i]}" stroke-width="${i ? 1.6 : 2.4}" opacity="${i ? 0.85 : 1}" points="${d.map((x, k) => `${k / Math.max(d.length - 1, 1) * W},${H - 6 - (x[m] - lo) / (hi - lo || 1) * (H - 12)}`).join(' ')}"/>`; });
    h += `</svg><div class="gantt-axis"><span>${(+lo).toFixed(m.includes('safety') ? 4 : 1)}</span><span>${(+hi).toFixed(m.includes('safety') ? 4 : 1)}</span></div>`;
  }
  $('#timelinesBody').innerHTML = h;
}
const toggleDrawer = (id, btn, render) => { const el = $(id), open = el.classList.toggle('hidden') === false; $(btn).setAttribute('aria-expanded', String(open)); if (open && render) render(); return open; };
$('#timelinesBtn').onclick = () => { if (toggleDrawer('#timelines', '#timelinesBtn', renderTimelines)) $('#inspector').classList.add('hidden'); };
$('#closeTimelines').onclick = () => { $('#timelines').classList.add('hidden'); $('#timelinesBtn').setAttribute('aria-expanded', 'false'); };
$('#labBtn').onclick = () => toggleDrawer('#lab', '#labBtn', () => renderLab($('#labBody'), D));
$('#closeLab').onclick = () => { $('#lab').classList.add('hidden'); $('#labBtn').setAttribute('aria-expanded', 'false'); };

// ------------------------------------------------------------------------------------------ picking
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
let downXY = null;
$('#gl').addEventListener('pointerdown', e => { downXY = [e.clientX, e.clientY]; });
$('#gl').addEventListener('pointerup', e => {
  if (!downXY || Math.hypot(e.clientX - downXY[0], e.clientY - downXY[1]) > 5) return;
  ndc.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  const i = agents.pick(ray, camera, ndc);
  if (i >= 0) { selected = i; selectedArea = null; openInspector(); renderAgent(i); return; }
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObjects([...city.areaFill.values()])[0];
  if (hit) { selectedArea = hit.object.userData.area; selected = -1; agents.select(-1); openInspector(); renderArea(selectedArea); }
});
$('#gl').addEventListener('pointermove', e => {
  const tip = $('#tip');
  ndc.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObjects([...city.areaFill.values()])[0];
  if (hit) { const a = areaByNum[hit.object.userData.area]; const L = LENSES[lens]; tip.innerHTML = `<b>${esc(a.name)}</b>${L ? `<br>${esc(L.fmt(L.v(a)))}` : ''}`; tip.style.left = `${e.clientX + 14}px`; tip.style.top = `${e.clientY + 14}px`; tip.style.opacity = 1; }
  else tip.style.opacity = 0;
});

// ------------------------------------------------------------------------------------------ controls
$('#play').onclick = () => { playing = !playing; $('#play').textContent = playing ? 'Pause' : 'Play'; };
document.querySelectorAll('.speeds button').forEach(b => b.onclick = () => { document.querySelectorAll('.speeds button').forEach(x => x.classList.remove('on')); b.classList.add('on'); speed = +b.dataset.speed; });
$('#quality').onchange = e => { quality = e.target.value; store('simchi-quality', quality); S.applyQuality(quality); nBuildings = city.buildBuildings({ low: 9000, medium: 26000, high: 60000 }[quality]); };
$('#lyrBuildings').onchange = e => { city.bldGroup.visible = e.target.checked; };
$('#lyrTrails').onchange = e => { opts.trails = e.target.checked; };
$('#lyrFlows').onchange = () => applyModeLayers();
$('#lyrIncidents').onchange = () => applyModeLayers();
$('#lyrRain').onchange = e => { S.rain.visible = e.target.checked; };
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Space') { e.preventDefault(); $('#play').click(); }
  if (e.code === 'ArrowRight') setTime(simT + (e.shiftKey ? 60 : 10));
  if (e.code === 'ArrowLeft') setTime(simT - (e.shiftKey ? 60 : 10));
  if (e.key === 'l') $('#labBtn').click();
});

// camera flights and the fly-through tour
let flight = null;
function flyTo(x, z, dist, tilt = 0.9, dur = 2600) {
  const from = { p: camera.position.clone(), t: controls.target.clone() };
  const to = { t: new THREE.Vector3(x, 0, z), p: new THREE.Vector3(x + dist * 0.45, dist * Math.sin(tilt), z + dist * Math.cos(tilt)) };
  flight = { from, to, t0: performance.now(), dur };
}
const TOUR = [['The Loop', 32, 2600, 0.6], ['Near North Side', 8, 3800, 0.75], ['Hyde Park', 41, 5200, 0.9], ['O\'Hare', 76, 9000, 1.0], ['The whole city', null, 42000, 1.05]];
let tourStep = -1, tourTimer = 0;
$('#tourBtn').onclick = () => { tourStep = 0; tourTimer = 0; toast('Fly-through: Esc or drag to stop'); };
addEventListener('keydown', e => { if (e.key === 'Escape') tourStep = -1; });
$('#gl').addEventListener('pointerdown', () => { tourStep = -1; flight = null; });

// ------------------------------------------------------------------------------------------ live CTA
// Real routes and stations (GTFS) and near-live vehicles from the published snapshot.
let transit = null, transitLoading = null, lastPanel = 0;
function ensureTransit() {
  if (transit || transitLoading) return transitLoading;
  transitLoading = (async () => {
    try {
      const r = await fetch('data/transit.json');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const T = await r.json();
      transit = createTransit(scene, T);
      transit.setBusVisible($('#lyrBusRoutes').checked);
      transit.setBusColor(theme === 'neon' ? '#f5ff3b' : '#ffb547');
      $('#liveLines').innerHTML = T.routes.filter(x => x.type === 1).map(x => `<span><i style="background:${x.color}"></i>${esc(LINE_NAME[x.id] || x.long || x.id)}</span>`).join('') + '<span><i style="background:#9fb4cc;height:2px"></i>Bus routes</span>';
      applyModeLayers();
    } catch (e) { $('#livePanel').innerHTML = `<h2>Live CTA</h2><p>Could not load the CTA network: ${esc(e.message)}</p>`; }
    return transit;
  })();
  return transitLoading;
}
const LINE_NAME = { Red: 'Red', Blue: 'Blue', Brn: 'Brown', G: 'Green', Org: 'Orange', P: 'Purple', Pink: 'Pink', Y: 'Yellow' };
$('#lyrBusRoutes').onchange = e => { if (transit) { transit.setBusVisible(e.target.checked); transit.setBusMarkers(e.target.checked); } };
$('#lyrReplay').onchange = e => { if (transit) transit.setReplay(e.target.checked); };
let pSpeed = 1;
document.querySelectorAll('[data-pspeed]').forEach(b => b.onclick = () => {
  pSpeed = +b.dataset.pspeed;
  document.querySelectorAll('[data-pspeed]').forEach(x => x.classList.toggle('on', +x.dataset.pspeed === pSpeed));
  if (transit) transit.setSpeed(pSpeed);
  if (mapApi) mapApi.setSpeed(pSpeed);
});
$('#lyrNetwork').onchange = () => applyModeLayers();
let reliability;
async function applyReliability() {
  const metric = $('#relMetric').value;
  await ensureTransit();
  if (!transit) return;
  if (metric && reliability === undefined) {
    try { const r = await fetch('data/reliability.json', { cache: 'no-store' }); reliability = r.ok ? await r.json() : null; } catch { reliability = null; }
  }
  const n = transit.setReliability(metric ? reliability : null, metric);
  if (metric) toast(reliability && n ? `Reliability lens: ${REL_METRICS[metric].label}; ${n} routes (teal good, red poor), observed vs GTFS schedule.`
    : 'Reliability lens: no observed reliability data yet. It is built from the polled history once the live feed has run.');
}
$('#relMetric').onchange = applyReliability;
function opsHtml(o) {
  if (!o) return '';
  const adv = o.holding.advice || [], A = o.anomalies || {};
  const n = k => (A[k] || []).length;
  return `<h3>Operations view <span class="prov simulated" title="Advisory: the holding rule failed its pre-registered simulated test">advisory</span></h3>
    <div>${adv.length ? `Holding advice for ${adv.length} bunched vehicle${adv.length > 1 ? 's' : ''}:<ul class="history">${adv.slice(0, 5).map(x => `<li>${esc(x.vehicle.replace(/^bus:/, 'Bus '))} · route ${esc(x.route)} · hold ${x.hold_min} min</li>`).join('')}</ul>` : 'No bunched vehicles flagged for holding.'}</div>
    <div class="row2"><div class="stat"><b>${n('jump') + n('stuck') + n('off_route')}</b><span>vehicle feed flags (jumps, stuck, off route)</span></div><div class="stat"><b>${n('outage')}</b><span>route-directions with no vehicle while ≥3 scheduled</span></div></div>`;
}
function renderLivePanel(st) {
  const el = $('#livePanel');
  const head = '<h2><span class="feeddot"></span>Live CTA <span class="prov observed">observed</span></h2>';
  const foot = `<p class="fine">Near-live: snapshots are polled server-side in GitHub Actions (the browser never calls CTA); GitHub runs the job at most every 5 minutes and can delay or skip it. Data: Chicago Transit Authority. SimChicago is not affiliated with or endorsed by CTA.</p>`;
  if (!transit || !st || st.state === 'loading') { el.innerHTML = `${head}<p>Loading the CTA network…</p>`; return; }
  const rails = transit.stats().routes;
  const network = `<h3>Network <span class="prov scheduled">scheduled</span></h3><div class="row2"><div class="stat"><b>${Object.values(rails).filter(r => r.type === 1).length}</b><span>'L' lines</span></div><div class="stat"><b>${Object.values(rails).filter(r => r.type === 3).length}</b><span>bus routes</span></div></div>`;
  if (st.state === 'none') { el.innerHTML = `${head}<div class="empty"><b>No snapshot published yet.</b>Routes and stations are from CTA's GTFS timetable.</div>${network}${foot}`; return; }
  const age = st.ageMin < 1 ? 'under a minute' : st.ageMin < 120 ? `${Math.round(st.ageMin)} min` : `${(st.ageMin / 60).toFixed(1)} h`;
  if (st.empty) {
    const keys = (st.notes || []).some(n => /no key/.test(n));
    el.innerHTML = `${head}<div class="empty"><b>${keys ? 'Waiting for the CTA API keys.' : 'The latest snapshot has no vehicle positions.'}</b>${keys ? 'The polling workflow ran but found no CTA_BUS_KEY / CTA_TRAIN_KEY secret, so it made no requests. Once the repository secrets are set, buses and trains appear here.' : ''}<div class="fine" style="margin-top:6px">Snapshot ${age} old. Notes: ${(st.notes || []).map(esc).join('; ') || '–'}</div></div>${network}${foot}`;
    return;
  }
  const s = transit.stats(), max = Math.max(1, ...Object.values(s.by));
  const lines = Object.entries(s.by).filter(([r]) => s.routes[r]?.type === 1).sort((a, b) => b[1] - a[1]);
  el.innerHTML = `${head}
    <div class="row2"><div class="stat"><div class="big">${fmtInt(st.bus)}</div><span>buses reporting</span></div><div class="stat"><div class="big">${fmtInt(st.train)}</div><span>trains reporting</span></div></div>
    <p class="fine">Snapshot <span class="age ${st.stale ? 'stale' : ''}">${age} old</span>${st.stale ? ' · stale (dimmed)' : ''} · ${st.replaying ? `playing back the ${st.windowMin.toFixed(0)} observed minutes ${st.speed > 1 ? `at ${st.speed}× speed` : 'at real speed'} along route shapes, ${st.delayMin.toFixed(0)} min behind real time` : 'each marker is the last reported position'}</p>
    ${(st.notes || []).length ? `<div class="empty" style="margin-top:8px"><b>Feed notes</b>${st.notes.map(n => esc(n)).join('<br>')}${st.notes.some(n => /Invalid API access key/.test(n)) ? '<br>CTA rejected a key: check the value of that repository secret.' : ''}</div>` : ''}
    <h3>Trains by line</h3><div class="linebars">${lines.map(([r, n]) => `<div><span>${esc(LINE_NAME[r] || r)}</span><i style="width:${n / max * 100}%;background:${s.routes[r].color}"></i><b>${n}</b></div>`).join('') || '<span class="fine">No trains in this snapshot.</span>'}</div>
    ${opsHtml(transit.ops)}${network}${foot}`;
}
// header status pill: reads the published snapshot once a minute (no CTA calls)
async function feedStatus() {
  const pill = $('#feedPill'), label = pill.querySelector('span');
  try {
    const r = await fetch(`live/latest.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('none');
    const s = await r.json(), ageMin = (Date.now() - Date.parse(s.generated_utc)) / 60000, n = (s.vehicles || []).length;
    pill.className = `feed ${n ? (ageMin < 30 ? 'ok' : 'warn') : 'warn'}`;
    label.textContent = n ? `Live · ${n} vehicles · ${ageMin < 60 ? Math.round(ageMin) + ' min' : (ageMin / 60).toFixed(1) + ' h'} ago` : (s.notes || []).some(x => /no key/.test(x)) ? 'Live feed · waiting for keys' : 'Live feed · no positions';
  } catch { pill.className = 'feed'; label.textContent = 'Live feed · no snapshot'; }
}
feedStatus(); setInterval(feedStatus, 60000);

// ------------------------------------------------------------------------------------------ theme
let theme = store('simchi-theme') || 'real';
function setTheme(t) {
  theme = t === 'neon' ? 'neon' : 'real';
  store('simchi-theme', theme);
  document.body.dataset.theme = theme;
  document.querySelectorAll('.theme button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.theme === theme)));
  const n = theme === 'neon' ? 1 : 0;
  city.uniforms.neon.value = n; S.setNeon(n);
  city.outlineMat.color.set(n ? '#ff2bd6' : '#5fd4ff');
  city.lakeMat.color.set(n ? '#14062a' : '#0f3a55');
  if (transit) transit.setBusColor(n ? '#f5ff3b' : '#ffb547');
  if (mapApi) mapApi.setTheme(theme);
}
document.querySelectorAll('.theme button').forEach(b => b.onclick = () => setTheme(b.dataset.theme));
setTheme(theme);
const NEON_SUN = new THREE.Vector3(-0.35, -0.42, -0.84).normalize();   // a fixed night sky for the neon look

// ------------------------------------------------------------------------------------------ 2D map
let mapApi = null, mapLoading = null, mapLast = 0, mapSnapAt = 0, mapLiveSnap = null, mapStatusAt = 0;
async function ensureMap() {
  if (mapApi || mapLoading) return mapLoading;
  if (!document.querySelector('link[href="maplibre-gl.css"]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'maplibre-gl.css'; document.head.appendChild(l); }
  const url = './map.js';
  mapLoading = import(url).then(mod => {
    mapApi = mod.createMap($('#mapCanvas'), { theme, originUtm: D.meta.origin_utm16n, toLonLat: (x, z) => localToLonLat(x, z, D.meta.origin_utm16n) });
    document.querySelectorAll('.map-panel [data-layer]').forEach(cb => { mapApi.setVisible(cb.dataset.layer, cb.checked); cb.onchange = () => { mapApi.setVisible(cb.dataset.layer, cb.checked); if (cb.dataset.layer === 'benches' && cb.checked) loadBenches(); if (cb.dataset.layer === 'safety') { $('#safetyOpts').hidden = !cb.checked; if (cb.checked) loadSafety(); } }; });
    setupRoutePicker();
    mapApi.onFollowChange(renderFollow);
    $('#onlyFollowed').onchange = e => mapApi.setOnlyFollowed(e.target.checked);
    refreshMapLive();
    return mapApi;
  }).catch(e => { $('#mapStatus').textContent = `Could not load the map: ${e.message}`; });
  return mapLoading;
}
async function refreshMapLive() {
  if (!mapApi) return;
  try {
    const r = await fetch(`live/latest.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('no snapshot');
    const s = await r.json();
    if (!mapLiveSnap || s.generated_utc !== mapLiveSnap.generated_utc) { mapLiveSnap = s; await mapApi.setLive(s); }
  } catch (e) { $('#mapStatus').textContent = e.message === 'no snapshot' ? 'Live: no snapshot published.' : `Live: the snapshot could not be read (${e.message}).`; }
  mapSnapAt = performance.now();
}
// route picker and followed vehicles (Map tab)
const pickedRail = new Set(), pickedBus = new Set();
async function setupRoutePicker() {
  let T;
  try { T = await (await fetch('data/transit.json')).json(); } catch { return; }
  const rail = T.routes.filter(r => r.type === 1), bus = T.routes.filter(r => r.type === 3);
  allRoutes = T.routes;
  $('#wmbRoutes').innerHTML = [...rail.map(r => `<option value="${esc(LINE_NAME[r.id] || r.id)}">${esc(LINE_NAME[r.id] || r.id)} Line</option>`), ...bus.map(r => `<option value="${esc(r.id)}">${esc(r.id)} ${esc(r.long)}</option>`)].join('');
  const go = () => { const q = $('#wmbRoute').value.trim(), id = q.split(/\s+/)[0];
    const r = T.routes.find(x => x.id.toLowerCase() === id.toLowerCase() || (LINE_NAME[x.id] || '').toLowerCase() === q.replace(/\s+line$/i, '').toLowerCase());
    r ? wmbShow(r) : q && toast(`No CTA route or line "${esc(q)}"`); };
  $('#wmbGo').onclick = go; $('#wmbRoute').onkeydown = e => { if (e.key === 'Enter') go(); };
  $('#wmbStop').onchange = e => wmbPick(e.target.value);
  mapApi.onStopClick(id => wmbPick(id));
  $('#railChips').innerHTML = rail.map(r => `<button class="chip" data-r="${esc(r.id)}" aria-pressed="false"><i style="background:${r.color}"></i>${esc(LINE_NAME[r.id] || r.id)}</button>`).join('');
  $('#busList').innerHTML = bus.map(r => `<option value="${esc(r.id)}">${esc(r.id)} ${esc(r.long)}</option>`).join('');
  document.querySelectorAll('#railChips .chip').forEach(b => b.onclick = () => { const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(on)); on ? pickedRail.add(b.dataset.r) : pickedRail.delete(b.dataset.r); applyRoutes(); });
  const add = () => { const v = $('#busPick').value.trim().split(/\s+/)[0]; if (bus.some(r => r.id === v)) { pickedBus.add(v); $('#busPick').value = ''; drawBusChips(bus); applyRoutes(); } else if (v) toast(`No CTA bus route "${esc(v)}"`); };
  $('#busAdd').onclick = add; $('#busPick').onkeydown = e => { if (e.key === 'Enter') add(); };
}
// ---- Where's my bus? Distances along the route and scheduled running times come from the GTFS
// stop patterns; positions are the latest ones CTA reported in the published snapshot.
let allRoutes = [], wmb = null, wmbAt = 0;
async function wmbShow(route) {
  let d;
  try { const r = await fetch(`data/map/stops/${encodeURIComponent(route.id)}.json`); if (!r.ok) throw new Error(`HTTP ${r.status}`); d = await r.json(); }
  catch (e) { toast(`No stop list for route ${esc(route.id)}`); return; }
  for (const p of d.patterns) { p.S = stopDistances(p.shape, p.stops); p.toward = p.stops[p.stops.length - 1][1]; }
  const opts = [], seen = new Set();
  for (const p of d.patterns) for (const st of p.stops) { const k = st[0]; if (seen.has(k)) continue; seen.add(k); opts.push({ id: k, name: st[1], lon: st[4], lat: st[5], toward: p.toward }); }
  wmb = { route, d, stops: opts, stop: null };
  mapApi.showRouteStops(opts, route.color);
  mapApi.setMyStop(null);
  if (route.type === 1) { pickedRail.add(route.id); const c = document.querySelector(`#railChips .chip[data-r="${route.id}"]`); if (c) c.setAttribute('aria-pressed', 'true'); }
  else { pickedBus.add(route.id); drawBusChips(allRoutes.filter(r => r.type === 3)); }
  applyRoutes();
  const sel = $('#wmbStop'); sel.hidden = false;
  sel.innerHTML = `<option value="">Choose your stop…</option>` + [...new Set(opts.map(o => o.toward))].map(tw =>
    `<optgroup label="Toward ${esc(tw)}">${opts.filter(o => o.toward === tw).map(o => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('')}</optgroup>`).join('');
  $('#wmbHint').textContent = `${route.type === 1 ? (LINE_NAME[route.id] || route.id) + ' Line' : 'Route ' + route.id}: ${opts.length} stops. Choose yours, or click it on the map.`;
  $('#wmbOut').innerHTML = '';
}
function wmbPick(id) {
  if (!wmb) return;
  const st = wmb.stops.find(s => s.id === id); if (!st) return;
  wmb.stop = st; $('#wmbStop').value = id;
  mapApi.setMyStop(st); mapApi.flyTo(st.lon, st.lat, 14);
  wmbRender();
}
function chicagoHour(ms) { return parseInt(new Date(ms).toLocaleString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }), 10) % 24; }
const BAND_LABEL = { early: 'early-morning', am_peak: 'morning-peak', midday: 'midday', pm_peak: 'evening-peak', evening: 'evening', night: 'night' };
function wmbRender() {
  const st = wmb.stop, now = Date.now(), snap = mapApi.liveSnapshot();
  if (!snap) { $('#wmbOut').innerHTML = '<p class="fine">No live snapshot is loaded yet.</p>'; return; }
  const band = bandForHour(chicagoHour(now)), rows = [];
  for (const v of snap.vehicles) {
    if (v.route !== wmb.route.id) continue;
    const track = v.track.map(q => [q[1], q[2]]);
    let best = null;
    for (const p of wmb.d.patterns) {
      const i = p.stops.findIndex(s => s[0] === st.id); if (i < 0) continue;
      const pos = patternPosition(p.shape, track, v.hdg); if (!pos) continue;
      const ds = p.S[i] - pos.s; if (ds < -60) continue;                  // already past the stop
      const useBand = p.off[band] ? band : Object.keys(p.off)[0];
      const offs = useBand ? p.off[useBand] : null;
      const sched = offs ? Math.max(0, offsetAt(p.S, offs, p.S[i]) - offsetAt(p.S, offs, pos.s)) : null;
      const c = { v, dist: Math.max(0, ds), sched, band: useBand, how: pos.how, toward: p.toward, rank: (pos.how === 'unconfirmed' ? 1e7 : 0) + Math.max(0, ds) };
      if (!best || c.rank < best.rank) best = c;
    }
    if (best) rows.push(best);
  }
  rows.sort((a, b) => a.rank - b.rank);
  const km = m => m < 60 ? 'at your stop' : m < 1000 ? `${Math.round(m / 10) * 10} m before your stop` : `${(m / 1000).toFixed(1)} km before your stop`;
  const ago = iso => { const m = (now - Date.parse(iso)) / 60000; return m < 1 ? 'under a minute ago' : `${Math.round(m)} min ago`; };
  const name = v => v.mode === 'train' ? `${LINE_NAME[v.route] || v.route} Line run ${esc(v.id.split(':').pop())}` : `Bus ${esc(v.route)} #${esc(v.id.split(':').pop())}`;
  $('#wmbOut').innerHTML = `<p class="fine"><b>${esc(st.name)}</b>${rows.length ? ` · ${rows.length} on the way, nearest first` : ''}</p>` + (rows.slice(0, 8).map(r => `<div class="fitem wmbrow"><i style="background:${esc(wmb.route.color)}"></i><div><b>${name(r.v)}</b>
      <span>${esc(r.v.dest ? 'to ' + r.v.dest : 'toward ' + r.toward)} · ${km(r.dist)} along the route</span>
      <span>${r.sched !== null && r.dist >= 60 ? `Timetable: ${Math.round(r.sched)} min from there (${BAND_LABEL[r.band] || r.band} schedule) · ` : ''}position reported ${ago(r.v.t_utc)}${r.how === 'unconfirmed' ? ' · not moving, direction unconfirmed' : ''}${r.v.dly ? ' · CTA flags it delayed' : ''}</span></div>
      <button data-wf="${esc(r.v.id)}" title="Follow on the map">Follow</button></div>`).join('') ||
    '<p class="fine">No vehicle on this route is heading to this stop in the latest snapshot.</p>') +
    `<p class="fine">The timetable figure is CTA's scheduled running time from the vehicle's reported position to your stop, not a prediction. Positions are the latest reported in the published snapshot; the vehicle has moved since.</p>`;
  document.querySelectorAll('[data-wf]').forEach(b => b.onclick = () => { if (mapApi.follow(b.dataset.wf)) mapApi.flyToVehicle(b.dataset.wf); });
}
function drawBusChips(bus) {
  $('#busChips').innerHTML = [...pickedBus].map(id => `<button class="chip" aria-pressed="true" data-b="${esc(id)}">${esc(id)} ${esc((bus.find(r => r.id === id) || {}).long || '')}<span class="x">×</span></button>`).join('');
  document.querySelectorAll('#busChips .chip').forEach(b => b.onclick = () => { pickedBus.delete(b.dataset.b); drawBusChips(bus); applyRoutes(); });
}
function applyRoutes() {
  const set = new Set([...pickedRail, ...pickedBus]);
  mapApi.setRouteFilter(set);
  $('#routeHint').textContent = set.size ? `Showing ${set.size} route${set.size > 1 ? 's' : ''} (and anything you follow).` : 'Showing every route. Pick lines or bus routes to narrow it.';
}
function renderFollow(list) {
  $('#followCount').textContent = `${list.length} / 10`;
  $('#followHint').hidden = list.length > 0;
  $('#followList').innerHTML = list.map(f => `<div class="fitem"><i style="background:${f.color || '#999'}"></i><div><b>${f.mode === 'train' ? (LINE_NAME[f.route] || f.route) + ' Line' : 'Bus ' + esc(f.route)}</b><span>${esc(f.dest ? 'to ' + f.dest : '')}${f.dly ? ' · delayed' : ''}</span></div>
    <button data-go="${esc(f.id)}" title="Fly to">◎</button><button data-rm="${esc(f.id)}" title="Stop following">×</button></div>`).join('');
  document.querySelectorAll('[data-go]').forEach(b => b.onclick = () => mapApi.flyToVehicle(b.dataset.go));
  document.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => mapApi.unfollow(b.dataset.rm));
}

// ---- terminal cities: New York and Los Angeles (layers from data/city/<city>/manifest.json)
let cityApi = {}, cityNow = 'chicago';
const staleDays = l => l.data_through ? (Date.now() - Date.parse(l.data_through)) / 864e5 : 0;
const DEFAULT_ON = { boundary: true, areas: true, roads: true, transit: true, crashes: true, crime: true, requests311: false, streetlights: false };
async function showCity(c) {
  cityNow = c;
  document.querySelectorAll('.city-switch [data-city]').forEach(b => b.classList.toggle('on', b.dataset.city === c));
  const chi = c === 'chicago';
  $('#mapCanvas').hidden = !chi; $('#chiPanel').hidden = !chi; $('#cityCanvas').hidden = chi; $('#cityPanel').hidden = chi;
  if (chi) { if (mapApi) mapApi.resize(); return; }
  await ensureMap();
  if (!cityApi[c]) {
    const holder = document.createElement('div'); holder.style.cssText = 'position:absolute;inset:0'; holder.dataset.city = c;
    $('#cityCanvas').appendChild(holder);
    try { cityApi[c] = await (await import('./map.js')).createCityMap(holder, c, { theme }); }
    catch (e) { $('#cityPanel').innerHTML = `<h2>${esc(c)}</h2><p class="fine">City layers not published yet (${esc(e.message)}).</p>`; return; }
  }
  $('#cityCanvas').querySelectorAll('[data-city]').forEach(h => { h.style.display = h.dataset.city === c ? 'block' : 'none'; });
  const api = cityApi[c], m = api.manifest;
  $('#cityPanel').innerHTML = `<h2>${esc(m.name)}</h2>
    <p class="fine">Every layer comes from an official source, built ${esc(m.built_utc.slice(0, 10))}. Point data are counts per ~450 m cell over each dataset's own latest 12 months (311: 30 days), so stale data show their real dates. Source portal: <a href="${esc(m.portal)}" target="_blank" rel="noopener">${esc(m.portal.replace('https://', ''))}</a>.</p>
    ${m.layers.map(l => `<div class="clayer ${l.status === 'ok' ? '' : 'bad'}"><label class="tgl"><input type="checkbox" data-clayer="${esc(l.key)}" ${l.status === 'ok' && DEFAULT_ON[l.key] && staleDays(l) <= 60 ? 'checked' : ''} ${l.status === 'ok' ? '' : 'disabled'}><span></span>${esc(l.title)}</label>
      <div class="meta">${l.status !== 'ok' ? 'Unavailable at build time: ' + esc((l.reason || '').slice(0, 120)) : [l.period ? `data ${esc(l.period[0])} to ${esc(l.period[1])}` : '', l.rows ? `${Number(l.rows).toLocaleString('en-US')} records` : '', l.routes ? `${l.routes} lines, ${l.stations} stations` : '', l.top_types ? 'top: ' + Object.entries(l.top_types).slice(0, 3).map(([k, v]) => `${esc(k)} ${Number(v).toLocaleString('en-US')}`).join(', ') : '', l.link ? `<a href="${esc(l.link)}" target="_blank" rel="noopener">source</a>` : ''].filter(Boolean).join(' · ')}${staleDays(l) > 60 ? ` · <b>stale: last data ${esc(l.data_through)}</b>` : ''}</div></div>`).join('')}
    <p class="fine">Not affiliated with the City of New York, the City of Los Angeles, MTA or LA Metro.</p>`;
  $('#cityPanel').querySelectorAll('[data-clayer]').forEach(cb => { api.setVisible(cb.dataset.clayer, cb.checked); cb.onchange = () => api.setVisible(cb.dataset.clayer, cb.checked); });
  api.resize();
}
document.querySelectorAll('.city-switch [data-city]').forEach(b => b.onclick = () => showCity(b.dataset.city));

let safetyFc = null;
async function loadSafety() {
  if (!mapApi) return;
  if (!safetyFc) {
    try { const r = await fetch('data/map/safety.json'); if (!r.ok) throw new Error(`HTTP ${r.status}`); safetyFc = await r.json(); }
    catch { toast('No crash safety layer published yet.'); return; }
    const m = safetyFc.meta, sh = m.test.share;
    $('#safetyNote').innerHTML += ` ${safetyFc.features.length.toLocaleString('en-US')} sites with a serious crash, data through ${esc(m.data_through)}. Ranking test on 2025 ${m.test.pass ? 'passed' : '<b>failed</b>'}: the top 100 sites by empirical Bayes held ${(sh.EB * 100).toFixed(2)}% of 2025 serious crashes, raw counts ${(sh.raw * 100).toFixed(2)}%, 2024 alone ${(sh.y2024 * 100).toFixed(2)}%.`;
    $('#safetyBus').onchange = e => mapApi.setSafety(null, e.target.checked);
  }
  mapApi.setSafety(safetyFc, $('#safetyBus').checked);
}
let benchesLoaded = false;
async function loadBenches() {
  if (benchesLoaded || !mapApi) return;
  try {
    const r = await fetch('data/map/benches.json'); if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const fc = await r.json(); mapApi.setBenches(fc); benchesLoaded = true;
    const s = await fetch('data/map/benches_summary.json').then(x => x.ok ? x.json() : null).catch(() => null);
    const n = $('#benchNote'); n.hidden = false;
    n.innerHTML = s ? `${s.features.toLocaleString('en-US')} places to sit (OpenStreetMap data as of ${esc((s.osm_base || '').slice(0, 10))}, plus CTA's 2016 shelter list). Coverage is partial: OpenStreetMap holds an estimated ${(s.shelter_capture_recapture.osm_share_of_shelters * 100).toFixed(0)}% of sheltered bus stops (capture-recapture, upper bound). © OpenStreetMap contributors, ODbL.`
      : 'Benches: © OpenStreetMap contributors (ODbL), CTA shelter list.';
  }
  catch { toast('No benches layer published yet.'); }
}
$('#mapPlay').onclick = () => { playing = !playing; $('#mapPlay').textContent = playing ? 'Pause' : 'Play'; $('#play').textContent = playing ? 'Pause' : 'Play'; };

// ------------------------------------------------------------------------------------------ modes
let simStarted = false, mode = 'overview', insights = null, overviewDone = false, insightsDone = false;
fetch('data/insights.json').then(r => r.ok ? r.json() : null).then(j => { insights = j; if (mode === 'overview') renderMode(); if (mode === 'insights') renderMode(); }).catch(() => {});
function applyModeLayers() {
  const sim = mode === 'simulate', live = mode === 'live', ov = mode === 'overview';
  agents.points.visible = sim || ov;
  if (agents.trails) agents.trails.visible = sim || ov;
  incidents.group.visible = sim && $('#lyrIncidents').checked;
  flows.lines.visible = sim && $('#lyrFlows').checked;
  if (transit) {
    transit.group.visible = live || ov || (sim && $('#lyrNetwork').checked);
    transit.setBusVisible((live && $('#lyrBusRoutes').checked));
    transit.setPulses(ov);                                   // decorative pulses only on the Overview: Live shows reported positions only
  }
}
let dataDone = false, findingsDone = false;
function loadPortal(city) {
  const f = city === 'chicago' ? 'catalog.json' : `catalog_${city}.json`;
  fetch(`data/portal/${f}`).then(r => r.ok ? r.json() : null).catch(() => null).then(c => renderData($('#dataBody'), c, { city, onCity: loadPortal }));
}
function renderMode() {
  if (mode === 'findings' && !findingsDone) { findingsDone = true; Promise.all([Promise.resolve({ renderFindings }), fetch('data/findings.json').then(r => r.ok ? r.json() : null).catch(() => null)]).then(([m, f]) => m.renderFindings($('#findingsBody'), f)); }
  if (mode === 'data' && !dataDone) { dataDone = true; loadPortal('chicago'); }
  if (mode === 'overview' && !overviewDone && insights) { renderOverview($('#overviewBody'), insights, D); overviewDone = true; wireCards(); }
  if (mode === 'insights' && !insightsDone && insights) { renderInsights($('#insightsBody'), insights); insightsDone = true; }
}
function wireCards() {
  document.querySelectorAll('.ocard').forEach(c => c.addEventListener('pointermove', e => { const r = c.getBoundingClientRect(); c.style.setProperty('--mx', `${e.clientX - r.left}px`); c.style.setProperty('--my', `${e.clientY - r.top}px`); }));
}
const CAM = { overview: [5200, -6500, 30000, 0.95], live: [1800, -3200, 24000, 0.82], simulate: [2500, -2500, 26000, 1.0] };
function setMode(m) {
  if (!['overview', 'live', 'map', 'findings', 'insights', 'simulate', 'data'].includes(m)) m = 'overview';
  const prev = mode; mode = m;
  document.body.dataset.mode = m;
  document.querySelectorAll('.modes a').forEach(a => a.classList.toggle('on', a.dataset.mode === m));
  moveInk();
  if (m === 'live' || m === 'overview') ensureTransit();
  if (m === 'map') ensureMap().then(() => mapApi && mapApi.resize());
  if (m !== 'simulate' && m !== 'map') { playing = false; $('#play').textContent = 'Play'; tourStep = -1; }
  else if (!simStarted) { simStarted = true; playing = true; $('#play').textContent = 'Pause'; }   // start the week moving on first visit
  if (CAM[m] && prev !== m && !(prev === 'insights' && m === 'overview')) flyTo(...CAM[m].slice(0, 3), CAM[m][3], 2400);
  applyModeLayers();
  renderMode();
  if (m === 'live') { lastPanel = 0; renderLivePanel(transit ? transit.update(Date.now()) : { state: 'loading' }); }
}
function moveInk() {
  const on = document.querySelector('.modes a.on'), ink = document.querySelector('.mode-ink');
  if (!on || !ink) return;
  ink.style.left = `${on.offsetLeft}px`; ink.style.width = `${on.offsetWidth}px`;
}
addEventListener('resize', moveInk);
addEventListener('hashchange', () => setMode(location.hash.slice(1).split('/')[0]));

// real building footprints around the camera target (City of Chicago Building Footprints, syp8-uezg)
$('#footprintsBtn').onclick = async () => {
  const [x0, y0] = D.meta.origin_utm16n;
  const toLocal = (lo, la) => { const [E, N] = utmForward(lo, la, 16); return [E - x0, -(N - y0)]; };
  const c = controls.target, [lon0, lat0] = D.meta.origin_lonlat;
  const dLat = -c.z / 111320, dLon = c.x / (111320 * Math.cos(lat0 * Math.PI / 180));
  const lat = lat0 + dLat, lon = lon0 + dLon, h = 0.004;
  const url = `https://data.cityofchicago.org/resource/syp8-uezg.json?$limit=3000&$where=within_box(the_geom,${lat + h},${lon - h * 1.35},${lat - h},${lon + h * 1.35})`;
  toast('Fetching real building footprints from data.cityofchicago.org…');
  try {
    const res = await fetch(url); if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = await res.json();
    const n = city.addFootprints(rows.map(parseFootprint).filter(Boolean), toLocal);
    toast(`Loaded ${n} real footprints (heights from stories × 3.66 m).`);
  } catch (err) { toast(`Could not load footprints: ${esc(err.message)}`); }
};
function toast(html) { const t = document.createElement('div'); t.className = 'toast'; t.innerHTML = html; $('#toasts').appendChild(t); setTimeout(() => t.remove(), 4200); }

// ------------------------------------------------------------------------------------------ frame loop
const sunDir = new THREE.Vector3();
let last = performance.now(), lastInspect = -1, lastDay = -1, skip = 0;
function counters(c, live) {
  const day = Math.floor(simT / 1440), d = D.daily[Math.min(day, D.daily.length - 1)];
  const todayObs = D.incidents.filter(i => i.label === 'observed' && Math.floor(i.t / 1440) === day).length;
  $('#counters').innerHTML = [
    [fmtInt(c.out), 'out and about'], [fmtInt(c.travelling), 'travelling'], [fmtInt(c.home), 'at home'],
    [todayObs, 'incidents today', live.some(i => i.label === 'observed')], [d.agents_exposed, 'exposed today'],
  ].map(([v, l, alert]) => `<div class="counter ${alert ? 'alert' : ''}"><b>${v}</b><span>${l}</span></div>`).join('');
  if (day !== lastDay) {
    lastDay = day;
    $('#dayStats').innerHTML = `<span>Evening out <b>${d.mean_evening_out_min.toFixed(1)} min</b></span><span>Cancelled <b>${d.activities_cancelled}</b></span><span>Safety <b>${d.mean_perceived_safety.toFixed(4)}</b></span>`;
  }
}
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (playing) { simT += speed * dt; if (simT >= TOTAL - 1) { simT = TOTAL - 1; playing = false; $('#play').textContent = 'Play'; } scrub.value = simT; }
  if (flight) {
    const f = Math.min(1, (now - flight.t0) / flight.dur), e = f < 0.5 ? 4 * f * f * f : 1 - (-2 * f + 2) ** 3 / 2;
    camera.position.lerpVectors(flight.from.p, flight.to.p, e); controls.target.lerpVectors(flight.from.t, flight.to.t, e);
    if (f >= 1) flight = null;
  } else if (tourStep >= 0) {
    tourTimer -= dt;
    if (tourTimer <= 0) {
      const [name, num, dist, tilt] = TOUR[tourStep];
      const p = num ? areaByNum[num].c : [2500, -2500];
      flyTo(p[0], p[1], dist, tilt, 3400); toast(name); tourTimer = 6.5;
      tourStep = (tourStep + 1) % TOUR.length;
    }
  }
  if (mode === 'overview' && !flight) {           // slow orbit behind the overview
    const v = camera.position.clone().sub(controls.target); v.applyAxisAngle(new THREE.Vector3(0, 1, 0), dt * 0.035); camera.position.copy(controls.target).add(v);
  }
  controls.update();
  const camDist = camera.position.distanceTo(controls.target);
  if ((mode === 'insights' || mode === 'data' || mode === 'findings') && ++skip % 6) { requestAnimationFrame(frame); return; }   // the page covers the city: draw rarely
  if (mode === 'map') {                       // the 3D renderer is paused; only the residents' positions are computed
    if (mapApi && now - mapLast > 200) {
      mapLast = now;
      agents.update(simT, 1e9, opts);
      mapApi.setResidents(agents.pos, agents.state, agents.N);
      $('#mapClock').textContent = clockLabel(D.meta.start_date, simT) + ' · simulated week';
      if (now - mapSnapAt > 60000) refreshMapLive();
    }
    if (mapApi) {
      const st = mapApi.tick(Date.now());
      if (st && now - mapStatusAt > 1000) {
        mapStatusAt = now;
        const clk = ms => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: 'America/Chicago' });
        $('#mapStatus').innerHTML = st.stale ? `Live: ${st.total} vehicles, snapshot too old to play back; shown at their last reported position.`
          : st.speed === 0 ? `Live: ${st.shown} of ${st.total} vehicles at their latest reported position (latest poll ${clk(st.playbackMs)} Chicago time, <b>${st.delayMin.toFixed(1)} min ago</b>). Choose a replay speed to see them move.`
          : `Live: ${st.shown} of ${st.total} vehicles moving along their routes, replaying the ${st.windowMin.toFixed(0)} observed minutes ${st.speed > 1 ? `at ${st.speed}× speed` : 'at real speed'}, <b>${st.delayMin.toFixed(1)} min behind real time</b> (observed ${new Date(st.playbackMs).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: 'America/Chicago' })} Chicago time).`;
      }
    }
    requestAnimationFrame(frame); return;
  }

  // the simulated week sets the sun in Simulate; Live and Overview show Chicago now
  const sunMs = mode === 'simulate' ? utcMs(D.meta.start_date, simT, UTC_OFFSET_H) : Date.now();
  const sp = sunPosition(sunMs, LAT, LON);
  sunVector(sp.elevation, sp.azimuth, sunDir);
  if (theme === 'neon') sunDir.copy(NEON_SUN);
  const light = S.setSun(sunDir, S.rain.visible);
  city.uniforms.night.value = light.night;
  city.outlineMat.opacity = 0.22 + 0.25 * light.night;
  city.uniforms.time.value = now / 1000;
  opts.night = light.night; opts.speed = speed; opts.trails = $('#lyrTrails').checked && (mode === 'simulate' || mode === 'overview');
  const c = agents.update(simT, camDist, opts);
  const live = incidents.update(simT, camDist, radius);
  flows.update(now / 1000);
  S.updateRain(dt);
  if (transit && transit.group.visible) {
    transit.animate(now / 1000);
    const st = transit.update(Date.now());
    if (mode === 'live' && now - lastPanel > 1000) { lastPanel = now; renderLivePanel(st); }
  }
  if (selected >= 0) { agents.select(selected, camDist); if (Math.abs(simT - lastInspect) > 5) { lastInspect = simT; renderAgent(selected); } }
  if (lens === 'safety' && Math.floor(simT / 1440) !== lensDay) { lensDay = Math.floor(simT / 1440); applyLens(); }
  $('#clock').textContent = clockLabel(D.meta.start_date, simT);
  $('#playhead').style.left = `${simT / TOTAL * 100}%`;
  counters(c, live);
  updateLabels(live);
  composer.render();
  requestAnimationFrame(frame);
}
legend();
setMode(location.hash.slice(1).split('/')[0] || 'overview');
boot('Ready', 1);
$('#boot').classList.add('gone');
window.__simchi = { D, agents, city, S, setTime: t => setTime(t), flyTo, nBuildings: () => nBuildings, get simT() { return simT; } };
requestAnimationFrame(frame);
