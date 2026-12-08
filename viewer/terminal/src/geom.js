// Pure geometry and scale helpers of the map (tested in node).
export function bin(v, max) { if (!(v > 0) || !(max > 0)) return -1; return Math.min(3, Math.floor((Math.sqrt(v) / Math.sqrt(max)) * 4)); }

/** point in polygon (ray casting) over GeoJSON Polygon / MultiPolygon coordinates */
export function inPoly(x, y, geom) {
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
  for (const poly of polys) {
    let inside = false;
    for (let r = 0; r < poly.length; r++) {
      const ring = poly[r];
      let c = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
      }
      if (r === 0) inside = c; else if (c) inside = false;   // holes
    }
    if (inside) return true;
  }
  return false;
}
export function bbox(geom) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  const walk = (x) => { if (typeof x[0] === 'number') { a = Math.min(a, x[0]); b = Math.min(b, x[1]); c = Math.max(c, x[0]); d = Math.max(d, x[1]); } else x.forEach(walk); };
  walk(geom.coordinates);
  return [a, b, c, d];
}

