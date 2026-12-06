// Socrata (SODA 2.x / SoQL) access for the three portals, straight from the browser (the portals send CORS headers).
export const CITIES = {
  chi: { code: 'CHI', name: 'Chicago', portal: 'City of Chicago Data Portal', domain: 'data.cityofchicago.org', tz: 'America/Chicago', catalog: 'data/catalog_chi.json.gz',
    bounds: [-87.94, 41.64, -87.52, 42.03] },
  nyc: { code: 'NYC', name: 'New York City', portal: 'NYC Open Data', domain: 'data.cityofnewyork.us', tz: 'America/New_York', catalog: 'data/catalog_nyc.json.gz',
    bounds: [-74.26, 40.49, -73.70, 40.92] },
  la: { code: 'LA', name: 'Los Angeles', portal: 'City of Los Angeles Open Data', domain: 'data.lacity.org', tz: 'America/Los_Angeles', catalog: 'data/catalog_la.json.gz',
    bounds: [-118.67, 33.70, -118.15, 34.34] },
};

const cache = new Map();
export function resourceUrl(domain, id, params = {}, ext = 'json') {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') q.set(k.startsWith('$') ? k : '$' + k, v);
  return `https://${domain}/resource/${id}.${ext}?${q.toString()}`;
}
export async function soql(domain, id, params, { timeout = 45000 } = {}) {
  const url = resourceUrl(domain, id, params);
  if (cache.has(url)) return cache.get(url);
  const p = (async () => {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
    let r;
    try { r = await fetch(url, { signal: ctl.signal }); }
    catch (e) { throw new Error(e.name === 'AbortError' ? `timed out after ${timeout / 1000}s` : `could not reach ${domain} (${e.message}). If this page is a claude.ai preview, outside requests are blocked there: open the GitHub Pages copy to query the portals live.`); }
    finally { clearTimeout(t); }
    const txt = await r.text(); let j;
    try { j = JSON.parse(txt); } catch { throw new Error(`HTTP ${r.status}: ${txt.slice(0, 200)}`); }
    if (!r.ok || j.error) throw new Error(`HTTP ${r.status}: ${j.message || j.error || txt.slice(0, 200)}`);
    return j;
  })();
  cache.set(url, p);
  p.catch(() => cache.delete(url));
  return p;
}
export const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";

// ------------------------------------------------------------------ catalog
// Reads a .json or .json.gz file whatever the server's headers: gzip bytes are detected by their magic number.
export async function fetchJsonMaybeGz(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    if (!('DecompressionStream' in window)) throw new Error('this browser cannot read gzip (DecompressionStream missing)');
    return JSON.parse(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
  }
  return JSON.parse(new TextDecoder().decode(buf));
}
export const loadCatalog = (city) => fetchJsonMaybeGz(CITIES[city].catalog);

// ------------------------------------------------------------------ column roles
const DATE_T = new Set(['Calendar date', 'Date', 'Floating Timestamp', 'Fixed Timestamp']);
const GEO_T = new Set(['Point', 'Location']);
const NOT_CAT = /(^|_)(id|uid|guid|number|no|num|address|addr|street|name|names|desc|description|comments?|notes?|text|narrative|latitude|longitude|lat|lon|lng|x_coord|y_coord|xcoord|ycoord|coordinate|location|url|link|phone|email|zip_?code|zipcode|bin|bbl|block|lot|parcel|case|record|permit_?#|license_?number|account|apn|geom|the_geom|point|unique_key|crash_record_id|rd_no|incident)(_|$)/i;
const CAT_NUM = /(^|_)(ward|district|community_area|community_board|beat|borough|precinct|council_district|council|area|area_id|police_district|cd|year|month|day_of_week|hour|zip|zip_code|status|class|type|code|category)(_|$)/i;
const NOT_MEASURE = /(^|_)(id|year|month|day|hour|zip|code|ward|district|beat|area|precinct|latitude|longitude|lat|lon|lng|x_coord|y_coord|xcoord|ycoord|number|no|bin|bbl|block|lot|phone|council|community|borough)(_|$)/i;
const DATE_PREF = /^(date|crash_date|created_date|creation_date|date_occ|date_rptd|issue_date|inspection_date|application_start_date|license_start_date|start_date|incident_date|violation_date|service_date|sr_created_date|created|opened|requested_datetime|createddate)$/i;
const DATE_AVOID = /update|modif|closed|close|end|expir|resolution|completion|last|due|birth|dob|edit|load|refresh/i;

export function roles(columns) {
  const cols = (columns || []).filter((c) => !c.field.startsWith(':') && !c.field.startsWith('@'));
  const dates = cols.filter((c) => DATE_T.has(c.type));
  dates.sort((a, b) => score(b) - score(a));
  function score(c) { return (DATE_PREF.test(c.field) ? 4 : 0) + (/date|time|created|occur/i.test(c.field) ? 2 : 0) - (DATE_AVOID.test(c.field) ? 3 : 0); }
  const geo = cols.filter((c) => GEO_T.has(c.type));
  const lat = cols.find((c) => c.type === 'Number' && /^(latitude|lat|y_latitude)$/i.test(c.field));
  const lon = cols.find((c) => c.type === 'Number' && /^(longitude|lon|lng|long|x_longitude)$/i.test(c.field));
  const cats = cols.filter((c) => (c.type === 'Text' && !NOT_CAT.test(c.field)) || (c.type === 'Number' && CAT_NUM.test(c.field) && !/lat|lon/i.test(c.field)) || c.type === 'Checkbox');
  const pri = (c) => (c.type === 'Text' ? (/(^|_)(primary_type|type|category|status|class|kind|offense|violation|result|reason|complaint_type|descriptor|department|agency|borough|neighborhood|license_description|permit_type|crash_type|sr_type)(_|$)/i.test(c.field) ? 0 : 1) : c.type === 'Checkbox' ? 2 : 3);
  cats.sort((a, b) => pri(a) - pri(b));
  const measures = cols.filter((c) => c.type === 'Number' && !NOT_MEASURE.test(c.field) && !CAT_NUM.test(c.field));
  return { cols, dates, date: dates[0] || null, geo: geo[0] || null, lat, lon, cats, measures };
}

// SoQL WHERE from a filter list [{field, type, op, value}] and a time window on the date column
export function whereClause(filters, dateCol, windowDays) {
  const parts = [];
  for (const f of filters) {
    const c = f.field, num = f.type === 'Number', v = num ? Number(f.value) : q(f.value);
    switch (f.op) {
      case '=': parts.push(`${c} = ${v}`); break;
      case '!=': parts.push(`${c} != ${v}`); break;
      case '>': parts.push(`${c} > ${v}`); break;
      case '<': parts.push(`${c} < ${v}`); break;
      case '>=': parts.push(`${c} >= ${v}`); break;
      case '<=': parts.push(`${c} <= ${v}`); break;
      case 'contains': parts.push(`upper(${c}) like ${q('%' + String(f.value).toUpperCase() + '%')}`); break;
      case 'starts': parts.push(`upper(${c}) like ${q(String(f.value).toUpperCase() + '%')}`); break;
      case 'null': parts.push(`${c} IS NULL`); break;
      case 'notnull': parts.push(`${c} IS NOT NULL`); break;
    }
  }
  if (dateCol && windowDays) {
    const d = new Date(Date.now() - windowDays * 864e5).toISOString().slice(0, 10);
    parts.push(`${dateCol.field} >= ${q(d + 'T00:00:00')}`);
  }
  return parts.join(' AND ');
}
export const and = (...xs) => xs.filter(Boolean).map((x) => `(${x})`).join(' AND ');
export const portalPage = (domain, id) => `https://${domain}/d/${id}`;
