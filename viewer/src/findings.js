// Findings: every pre-registered test (pass or fail), measured fact and pending test, from data/findings.json
// (written by python -m simchi.findings from reports/; each entry names its source files).
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function eventChart(points) {
  const W = 560, H = 190, L = 44, R = 12, T = 14, B = 30;
  const xs = points.map(p => p.week), ys = points.map(p => p.difference * 100);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(-2, ...ys), y1 = Math.max(2, ...ys);
  const X = w => L + (w - x0) / (x1 - x0) * (W - L - R), Y = v => T + (y1 - v) / (y1 - y0) * (H - T - B);
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.week).toFixed(1)},${Y(p.difference * 100).toFixed(1)}`).join('');
  const ticks = [Math.ceil(y0 / 2) * 2]; while (ticks.at(-1) + 2 <= y1) ticks.push(ticks.at(-1) + 2);
  return `<svg class="fchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Weekly difference in log ridership, joining routes minus other routes">
    ${ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}" class="grid"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end">${t > 0 ? '+' : ''}${t}%</text>`).join('')}
    <line x1="${X(-0.5)}" x2="${X(-0.5)}" y1="${T}" y2="${H - B}" class="mark"/><text x="${X(-0.5) + 4}" y="${T + 10}" class="lab">joined</text>
    <path d="${path}" class="line"/>
    ${points.map(p => `<circle cx="${X(p.week)}" cy="${Y(p.difference * 100)}" r="2.6" class="${p.week < 0 ? 'pre' : 'post'}"><title>week ${p.week}: ${(p.difference * 100).toFixed(1)}%</title></circle>`).join('')}
    <text x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle">weeks from joining the Frequent Network</text></svg>`;
}

function barsChart(rows, note) {
  const max = Math.max(...rows.map(r => r.ceiling));
  return `<div class="fbars">${rows.map(r => `<div class="fbar"><span>${esc(r.label)}</span><div class="track"><i class="ceil" style="width:${r.ceiling / max * 100}%"></i><i class="val" style="width:${r.value / max * 100}%"></i></div><b>${(r.value * 100).toFixed(1)}% <em>${r.text ? esc(r.text) : `/ ${(r.ceiling * 100).toFixed(1)}%`}</em></b></div>`).join('')}
    <p class="fnote">${esc(note || "Solid: share of next year's serious crashes on the 100 worst sites by past counts. Faint: the most any 100 sites could hold (hindsight).")}</p></div>`;
}

const gh = (repo, path) => `${repo}/blob/main/${path}`;
function links(F, t) {
  const L = [];
  if (t.prereg && /^[0-9a-f]{7,}$/.test(t.prereg)) L.push(`<a href="${F.repo}/commit/${t.prereg}" target="_blank" rel="noopener">pre-registration ${esc(t.prereg)}</a>`);
  else if (t.prereg) L.push(`<span>${esc(t.prereg)}</span>`);
  if (t.code) L.push(`<a href="${gh(F.repo, t.code)}" target="_blank" rel="noopener">code</a>`);
  if (t.brief) L.push(`<a href="${gh(F.repo, t.brief)}" target="_blank" rel="noopener">brief</a>`);
  for (const s of t.sources || []) L.push(`<a href="${gh(F.repo, s)}" target="_blank" rel="noopener">${esc(s.replace('reports/', ''))}</a>`);
  return `<div class="flinks">${L.join('')}</div>`;
}

function testCard(F, t) {
  const ok = t.status === 'pass';
  return `<article class="fcard ${ok ? 'pass' : 'fail'}${t.chart ? ' wide' : ''}">
    <header><span class="st ${ok ? 'good' : 'bad'}"><b>${ok ? '✓' : '✕'}</b>${ok ? 'Pass' : 'Fail'}</span><span class="fid">${esc(t.id)}</span><span class="fdom">${esc(t.domain)}</span></header>
    <h3>${esc(t.title)}</h3>
    ${t.number ? `<div class="fnum">${esc(t.number)}${t.interval ? `<small>95% interval ${esc(t.interval)}</small>` : ''}</div>` : ''}
    <p>${esc(t.headline)}</p>
    ${t.chart && t.chart.type === 'event' ? eventChart(t.chart.points) : ''}
    ${t.actionable ? `<p class="fact"><b>So what:</b> ${esc(t.actionable)}</p>` : ''}
    <p class="fdesign">${esc(t.design)}</p>
    ${links(F, t)}</article>`;
}

export function renderFindings(root, F) {
  if (!F) { root.innerHTML = '<div class="page-inner"><h1>Findings</h1><p>No findings export (data/findings.json). Run <code>python -m simchi.findings</code>.</p></div>'; return; }
  const c = F.counts, T = [...F.tested].sort((a, b) => (a.status === 'pass' ? 0 : 1) - (b.status === 'pass' ? 0 : 1));
  root.innerHTML = `<div class="page-inner findings">
    <div class="page-head"><p class="eyebrow">Hypothesis tests · pre-registered</p>
      <h1>What the data showed, including what failed</h1>
      <p class="lede">Each test's design and pass rule were committed before its data were read. Failures stay on the board.</p></div>
    <div class="fscore">
      <div><b>${c.tests}</b><span>tests run</span></div><div class="good"><b>${c.passed}</b><span>passed</span></div>
      <div class="bad"><b>${c.failed}</b><span>failed</span></div><div><b>${c.measured}</b><span>measured facts</span></div><div><b>${c.pending}</b><span>scheduled</span></div></div>
    <h2>Tests</h2><div class="fgrid">${T.map(t => testCard(F, t)).join('')}</div>
    <h2>Measured facts</h2><div class="fgrid">${F.measured.map(m => `<article class="fcard info${m.chart ? ' wide' : ''}">
      <header><span class="st info"><b>i</b>${esc(m.note)}</span><span class="fid">${esc(m.id)}</span><span class="fdom">${esc(m.domain)}</span></header>
      <h3>${esc(m.title)}</h3><p>${esc(m.headline)}</p>${m.chart && m.chart.type === 'bars' ? barsChart(m.chart.rows, m.chart.note) : ''}${links(F, m)}</article>`).join('')}</div>
    <h2>Scheduled tests</h2><p class="fnote">Earliest run dates follow each pre-registered data minimum, counted from the first archived day.</p>
    <div class="fpend">${F.pending.map(p => `<div><b>${esc(p.earliest)}</b><span class="fid">${esc(p.id)}</span><p>${esc(p.title)}</p><small>${esc(p.rule)}</small></div>`).join('')}</div>
    <p class="page-foot">Generated from ${esc(F.generated_from)}.</p></div>`;
}
