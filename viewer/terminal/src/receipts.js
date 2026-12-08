// Badges, receipts and the language rule; the same rules as simchi/terminal/receipts.py (a test checks they agree).
export const BADGES = ['Measured', 'Pre-registered pass', 'Pre-registered fail', 'Exploratory', 'Insufficient data'];
export const PUBLIC_BADGES = BADGES.filter((b) => b !== 'Exploratory');
export const LAB_LABEL = 'Simulated';   // a label of the Lab's simulation output, not a sixth badge
export const CAUSAL = /\b(caus(?:e|es|ed|ing)|leads? to|led to|leading to|kill(?:s|ed|ing)?|driv(?:e|es|en|ing)|drove)\b/i;
const REQUIRED = {
  portal: ['dataset', 'query', 'fetched_utc', 'sha256', 'fields', 'module', 'commit'],
  pinned: ['file', 'sha256', 'title', 'module', 'commit'],
};

/** Why an item may not be shown in a public space; [] when it may. */
export function problems(item, { isPublic = true } = {}) {
  const out = [];
  const b = item?.badge;
  if (!BADGES.includes(b)) out.push(`badge ${JSON.stringify(b)} is not one of the five`);
  else if (isPublic && b === 'Exploratory') out.push('Exploratory item in a public view');
  if (b === 'Insufficient data') {
    if (!item.reason) out.push('Insufficient data without a reason');
    return out;
  }
  const r = item?.receipt;
  if (!r || typeof r !== 'object') return [...out, 'no receipt'];
  for (const k of REQUIRED[r.source] || ['source']) if (!r[k]) out.push(`receipt lacks ${k}`);
  const text = ['title', 'text', 'note'].map((k) => item[k] ?? '').join(' ');
  const m = text.match(CAUSAL);
  if (m && !item.causal_test_passed) out.push(`causal wording without a passed causal test: '${m[0]}'`);
  return out;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export { esc };

export function badgeHtml(b) {
  const cls = { 'Measured': 'm', 'Pre-registered pass': 'pass', 'Pre-registered fail': 'fail', 'Exploratory': 'x', 'Insufficient data': 'ins', [LAB_LABEL]: 'sim' }[b] || 'bad';
  const icon = { pass: '✓', fail: '✕', ins: '∅', x: '?', sim: '◇', m: '●' }[cls] || '!';
  return `<span class="badge b-${cls}"><span aria-hidden="true">${icon}</span> ${esc(b)}</span>`;
}

/** Receipt as rows [label, html], in the order of docs/TERMINAL_DESIGN.md section 5. */
export function receiptRows(r, badge) {
  if (!r) return [['receipt', 'none']];
  const rows = [];
  const ds = r.dataset;
  if (ds) rows.push(['dataset', `${esc(ds.id)}${ds.name ? ', ' + esc(ds.name) : ''}, <a href="${esc(ds.url)}" target="_blank" rel="noopener">${esc((ds.url || '').replace(/^https:\/\//, ''))}</a>`]);
  if (r.title && !ds?.name) rows.push(['title', esc(r.title)]);
  if (r.query) rows.push(['query', `<code>${esc(r.query)}</code>`]);
  rows.push(['data as of', esc(r.data_as_of || 'the portal gives no update time')]);
  if (r.source === 'portal') rows.push(['fetched', `${esc(r.fetched_utc)}, sha256 <code>${esc(r.sha256)}</code>`]);
  else rows.push(['file', `<code>${esc(r.file)}</code>${r.sha256 ? `, sha256 <code>${esc(r.sha256)}</code>` : ''}`]);
  for (const a of r.also || []) rows.push([a.label || 'also', `<code>${esc(a.file)}</code>${a.sha256 ? `, sha256 <code>${esc(a.sha256)}</code>` : ''}`]);
  if (r.fields) rows.push(['fields', Object.entries(r.fields).map(([k, v]) => `<code>${esc(k)}</code>: ${esc(v)}`).join('<br>')]);
  rows.push(['code', `<code>${esc(r.module)}</code>, commit <code>${esc(String(r.commit).slice(0, 12))}</code>`]);
  if (badge) rows.push(['badge', badgeHtml(badge)]);
  return rows;
}
