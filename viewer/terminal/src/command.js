// Command bar grammar (docs/TERMINAL_DESIGN.md section 3). Pure: text and current state in, new state out.
// The state is what the URL holds (route.js formats it), so every command yields a shareable address.

export const CITIES = ['chi', 'nyc', 'la'];
export const SPACES = ['board', 'map', 'explore', 'lab', 'sources'];
export const BOARDS = ['streets', 'services', 'permits', 'transit', 'supply'];
export const MAP_MODES = ['hex', 'choropleth', 'points', 'cluster'];
export const MAP_LAYERS = ['crashes', '311', 'permits', 'routes', 'live'];

export const HELP = [
  ['chi | nyc | la', 'switch city, keep the space'],
  ['compare chi nyc', 'Board in split view, same board for both cities'],
  ['map crashes 2024..2025 hex', 'Map: crashes, years 2024 to 2025, as H3 hexagons (hex, choropleth, points, cluster)'],
  ['map 311 rodents ward', '311 requests whose type matches "rodents", by ward / community district / council district'],
  ['route 66 gaps 30d', 'Lab: exploratory headway gaps of CTA route 66, last 30 days of the archive'],
  ['ds <id>', 'Explore: open dataset <id> of the current city'],
  ['ds search <words>', 'Explore: search the catalogs of the three cities'],
  ['find <topic>', 'findings feed filtered by topic'],
  ['sources', 'the portals and datasets behind every number, and their terms of use'],
  ['help', 'this list'],
];

const AREA_WORDS = { ward: 'ward', wards: 'ward', area: 'community_area', 'community_area': 'community_area', ca: 'community_area',
  district: 'district', cd: 'district', cb: 'district', board: 'district', borough: 'borough', boro: 'borough',
  council: 'district', nc: 'neighborhood_council' };

const ID = /^[a-z0-9]{4}-[a-z0-9]{4}$/;

export class CommandError extends Error {}

/** parse(text, state) -> {state, message?}. Throws CommandError for input that names a command but is malformed. */
export function parse(text, state = {}) {
  const base = { city: 'chi', space: 'board', board: 'streets', ...state };
  const raw = String(text ?? '').trim();
  const t = raw.toLowerCase().split(/\s+/).filter(Boolean);
  if (!t.length) throw new CommandError('empty command: type help for the list');
  const [head, ...rest] = t;
  const keep = (o) => ({ state: o });

  if (CITIES.includes(head) && rest.length === 0) return keep({ ...strip(base), city: head, space: base.space, board: base.board, compare: undefined });
  if (head === 'help' || head === '?') return { state: base, help: true };

  if (head === 'compare') {
    if (rest.length !== 2 || !rest.every((c) => CITIES.includes(c)) || rest[0] === rest[1])
      throw new CommandError('compare needs two different cities: compare chi nyc');
    return keep({ city: rest[0], compare: rest[1], space: 'board', board: base.board });
  }

  if (head === 'map') {
    const o = { city: base.city, space: 'map' };
    if (!rest.length) return keep(o);
    const [layer, ...args] = rest;
    if (!MAP_LAYERS.includes(layer)) throw new CommandError(`unknown map layer "${layer}": ${MAP_LAYERS.join(', ')}`);
    o.layer = layer;
    const words = [];
    for (const a of args) {
      const yr = a.match(/^(\d{4})(?:\.\.(\d{4}))?$/);
      if (yr) {
        const y0 = +yr[1], y1 = +(yr[2] ?? yr[1]);
        if (y1 < y0) throw new CommandError(`year range runs backwards: ${a}`);
        o.from = `${y0}`; o.to = `${y1}`;
      } else if (MAP_MODES.includes(a)) o.mode = a;
      else if (AREA_WORDS[a]) { o.geo = AREA_WORDS[a]; o.mode = o.mode || 'choropleth'; }
      else words.push(a);
    }
    if (words.length) {
      if (layer === 'crashes') throw new CommandError(`unexpected "${words.join(' ')}" after map crashes`);
      o.q = words.join(' ');
    }
    if (layer === '311' || layer === 'permits') o.mode = o.mode || 'choropleth';
    if (layer === 'crashes') o.mode = o.mode || 'hex';
    return keep(o);
  }

  if (head === 'route') {
    const m = raw.match(/^route\s+(\S+)(?:\s+gaps)?(?:\s+(\d+)d)?\s*$/i);
    if (!m || !/gaps/i.test(raw)) throw new CommandError('route needs a route and "gaps": route 66 gaps 30d');
    const days = m[2] ? +m[2] : 30;
    if (!(days >= 1 && days <= 366)) throw new CommandError('days must be between 1 and 366');
    return keep({ city: 'chi', space: 'lab', view: 'gaps', route: m[1].toUpperCase(), days: String(days) });
  }

  if (head === 'ds') {
    if (rest[0] === 'search') {
      const q = raw.replace(/^ds\s+search\s*/i, '').trim();
      if (!q) throw new CommandError('ds search needs words: ds search crashes');
      return keep({ city: base.city, space: 'explore', q });
    }
    if (rest.length === 1 && ID.test(rest[0])) return keep({ city: base.city, space: 'explore', ds: rest[0] });
    throw new CommandError('ds needs a dataset id (abcd-1234) or "search <words>"');
  }

  if (head === 'find') {
    const q = raw.replace(/^find\s*/i, '').trim();
    if (!q) throw new CommandError('find needs a topic: find crashes');
    return keep({ city: base.city, space: 'board', board: 'feed', q });
  }

  if (SPACES.includes(head) && rest.length === 0) return keep(head === 'board' ? { city: base.city, space: head, board: base.board } : { city: base.city, space: head });
  if (BOARDS.includes(head) && rest.length === 0) return keep({ city: base.city, space: 'board', board: head });
  if (ID.test(head) && rest.length === 0) return keep({ city: base.city, space: 'explore', ds: head });
  // anything else is a catalog search
  return keep({ city: base.city, space: 'explore', q: raw });
}

function strip(s) { const { compare, ...o } = s; return o; }

/** Autocomplete: the command forms whose start matches the typed text. */
export function suggest(text) {
  const t = String(text || '').trim().toLowerCase();
  const forms = ['chi', 'nyc', 'la', 'compare chi nyc', 'compare chi la', 'compare nyc la', 'map crashes 2024..2025 hex',
    'map crashes cluster', 'map 311 rodents ward', 'map permits', 'map routes', 'map live', 'route 66 gaps 30d', 'ds search ',
    'find ', 'board', 'map', 'explore', 'lab', ...BOARDS, 'help'];
  return t ? forms.filter((f) => f.startsWith(t) && f !== t).slice(0, 8) : forms.slice(0, 8);
}
