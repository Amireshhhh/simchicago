// URL <-> state. #/<city>/<space>[/<board|ds>]?k=v... Pure functions; the shell listens to hashchange.
import { CITIES, SPACES } from './command.js';

const ORDER = ['compare', 'layer', 'mode', 'geo', 'from', 'to', 'q', 'view', 'route', 'days', 'split', 't'];

export function format(s) {
  const city = CITIES.includes(s.city) ? s.city : 'chi';
  const space = SPACES.includes(s.space) ? s.space : 'board';
  let path = `#/${city}/${space}`;
  if (space === 'board' && s.board) path += `/${encodeURIComponent(s.board)}`;
  if (space === 'explore' && s.ds) path += `/${encodeURIComponent(s.ds)}`;
  const qs = new URLSearchParams();
  for (const k of ORDER) if (s[k] != null && s[k] !== '') qs.set(k, String(s[k]));
  const q = qs.toString();
  return q ? `${path}?${q}` : path;
}

export function parseHash(hash) {
  const h = String(hash || '').replace(/^#/, '');
  const [p, q = ''] = h.split('?');
  const parts = p.split('/').filter(Boolean).map(decodeURIComponent);
  const s = { city: CITIES.includes(parts[0]) ? parts[0] : 'chi', space: SPACES.includes(parts[1]) ? parts[1] : 'board' };
  if (s.space === 'board') s.board = parts[2] || 'streets';
  if (s.space === 'explore' && parts[2]) s.ds = parts[2];
  const qs = new URLSearchParams(q);
  for (const k of ORDER) if (qs.has(k)) s[k] = qs.get(k);
  if (s.compare && (!CITIES.includes(s.compare) || s.compare === s.city)) delete s.compare;
  return s;
}
