// SoQL builder for live Explore queries (anonymous SODA 2.x; the app token is server-side only and never here).
// Typed validation: a filter whose value does not fit the column type is refused with a message, never sent.
export const DOMAINS = { chi: 'data.cityofchicago.org', nyc: 'data.cityofnewyork.us', la: 'data.lacity.org' };
export class FilterError extends Error {}

const NUM_T = new Set(['Number', 'Money', 'Percent', 'number', 'money', 'percent']);
const DATE_T = new Set(['Calendar date', 'Date', 'Floating Timestamp', 'Fixed Timestamp', 'calendar_date', 'floating_timestamp', 'fixed_timestamp', 'date']);
const BOOL_T = new Set(['Checkbox', 'checkbox']);
const OPS = { '=': '=', '!=': '!=', '>': '>', '>=': '>=', '<': '<', '<=': '<=' };
const FIELD = /^[a-z_][a-z0-9_]*$/i;
const DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?)?$/;

export const kindOf = (type) => (NUM_T.has(type) ? 'number' : DATE_T.has(type) ? 'date' : BOOL_T.has(type) ? 'bool' : 'text');
export const quote = (s) => "'" + String(s).replace(/'/g, "''") + "'";

/** One typed filter {field, type, op, value} as a SoQL condition. */
export function condition(f) {
  if (!FIELD.test(f?.field || '')) throw new FilterError(`not a column name: ${JSON.stringify(f?.field)}`);
  const k = kindOf(f.type);
  const op = f.op || '=';
  if (op === 'contains') {
    if (k !== 'text') throw new FilterError(`"contains" applies to text columns; ${f.field} is ${k}`);
    if (!String(f.value ?? '').trim()) throw new FilterError(`empty text for ${f.field}`);
    return `upper(${f.field}) like ${quote('%' + String(f.value).toUpperCase() + '%')}`;
  }
  if (op === 'null' || op === 'not null') return `${f.field} IS ${op === 'null' ? 'NULL' : 'NOT NULL'}`;
  if (!OPS[op]) throw new FilterError(`unknown operator ${JSON.stringify(op)}`);
  if (k === 'number') {
    const s = String(f.value ?? '').trim();
    const v = s === '' ? NaN : Number(s);
    if (!Number.isFinite(v)) throw new FilterError(`${f.field} needs a finite number, got ${JSON.stringify(f.value)}`);
    return `${f.field} ${op} ${v}`;
  }
  if (k === 'date') {
    const s = String(f.value ?? '').trim();
    if (!DATE.test(s) || Number.isNaN(Date.parse(s.length === 10 ? s + 'T00:00:00Z' : s + 'Z'))) throw new FilterError(`${f.field} needs a date YYYY-MM-DD, got ${JSON.stringify(f.value)}`);
    return `${f.field} ${op} ${quote(s.length === 10 ? s + 'T00:00:00' : s)}`;
  }
  if (k === 'bool') {
    if (!['true', 'false'].includes(String(f.value))) throw new FilterError(`${f.field} needs true or false`);
    if (op !== '=' && op !== '!=') throw new FilterError(`${op} does not apply to true/false`);
    return `${f.field} ${op} ${f.value}`;
  }
  if (String(f.value ?? '') === '') throw new FilterError(`empty text for ${f.field}`);
  return `${f.field} ${op} ${quote(f.value)}`;
}

export const where = (filters = []) => filters.map(condition).map((c) => `(${c})`).join(' AND ');

export function url(city, id, params = {}, ext = 'json') {
  if (!DOMAINS[city]) throw new FilterError(`unknown city ${city}`);
  if (!/^[a-z0-9]{4}-[a-z0-9]{4}$/.test(id)) throw new FilterError(`not a dataset id: ${id}`);
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') qs.set(k, String(v));
  return `https://${DOMAINS[city]}/resource/${id}.${ext}?${qs}`;
}

const cache = new Map();
/** fetch with a per-URL cache; errors carry the portal's message. */
export async function run(u, { timeout = 45000, fetchImpl = fetch } = {}) {
  if (cache.has(u)) return cache.get(u);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetchImpl(u, { signal: ctl.signal, headers: { Accept: 'application/json' } });
    const body = await r.text();
    if (!r.ok) {
      let msg = body.slice(0, 300);
      try { const j = JSON.parse(body); msg = j.message || j.error || msg; } catch { /* plain text */ }
      throw new Error(`portal answered ${r.status}: ${msg}`);
    }
    const j = JSON.parse(body);
    cache.set(u, j);
    return j;
  } finally { clearTimeout(t); }
}
