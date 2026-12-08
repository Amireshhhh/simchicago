// Sources space: every portal and dataset the terminal shows, with each source's terms as far as they were read.
// All text comes from data/sources.json (simchi/terminal/sources.py); nothing here states a term by itself.
import { esc } from './receipts.js';

const a = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text || href)}</a>`;

export function termsHtml(t) {
  if (t.status === 'owner_read') {
    return `<p><b>Terms read by the project owner on ${esc(t.read)}.</b> No text of the terms is quoted here. Terms page: ${a(t.terms_url)}</p>`;
  }
  if (t.status !== 'read') {
    return `<p class="terms-unread"><b>Terms not yet read by this project.</b> ${esc(t.why || '')}. Terms page: ${a(t.terms_url)}</p>`;
  }
  return `<p>${esc(t.summary || '')} Terms: ${a(t.terms_url)} (read ${esc(t.read)}; verbatim quotes in <code>${esc(t.doc)}</code> of the repository).</p>
    ${t.disclaimer ? `<blockquote class="disclaimer">${esc(t.disclaimer)}</blockquote>` : ''}`;
}

export function sourcesHtml(s, current) {
  const cities = [...s.cities].sort((x, y) => (x.city === current ? -1 : y.city === current ? 1 : 0));
  return `<div class="space-head"><h1>Sources and terms</h1></div>
  <div class="sources">
  <p>City Terminal is an independent project. It is not affiliated with, endorsed by or sponsored by the City of Chicago, the City of New York, the City of Los Angeles, the Chicago Transit Authority or any agency named below. Every number is computed from the public datasets listed here; each panel's receipt names its dataset and query.</p>
  ${cities.map((c) => `<section class="panel src" aria-labelledby="src-${esc(c.city)}">
    <h2 id="src-${esc(c.city)}">${esc(c.name)}: ${esc(c.portal)} open data portal</h2>
    <p>Portal: ${a(c.home)} · data served from ${a(`https://${c.domain}`, c.domain)} · catalog: ${a(c.catalog_api)} (Data supply board and Explore; catalog read ${esc(c.catalog_fetched_utc.slice(0, 10))})</p>
    ${termsHtml(c.terms)}
    <table class="t"><caption class="sr">Datasets of ${esc(c.name)} used by the terminal</caption>
      <thead><tr><th scope="col">Dataset</th><th scope="col">Published by</th><th scope="col">Used in</th></tr></thead>
      <tbody>${c.datasets.map((d) => `<tr><td>${a(d.link, d.name || d.id)} <span class="units">${esc(d.id)}</span></td><td>${esc(d.owner || 'not stated in the catalog')}</td><td>${esc(d.uses.join('; '))}</td></tr>`).join('')}</tbody></table>
  </section>`).join('')}
  ${s.others.map((o) => `<section class="panel src"><h2>${esc(o.name)}</h2>
    <p>${a(o.home)}${o.credit ? ` · credit shown: “${esc(o.credit)}”` : ''}</p>${termsHtml(o)}</section>`).join('')}
  </div>`;
}

export async function render(host, ctx, state) {
  try {
    const s = await ctx.load('sources.json');
    host.innerHTML = sourcesHtml(s, state.city);
  } catch (e) {
    host.innerHTML = `<div class="empty"><b>No sources file</b>${esc(e.message)}</div>`;
  }
  return null;
}
