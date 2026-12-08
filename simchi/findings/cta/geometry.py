"""Polylines of the 400 m bus segments in local metres (x, z) and lon/lat."""
from __future__ import annotations

import numpy as np


def cut(shape, cum, a: float, b: float) -> np.ndarray:
    """Points of polyline `shape` (cumulative lengths `cum`) between along-distances a < b, ends interpolated."""
    sh = np.asarray(shape, float)
    pts = []
    for s in [a] + [c for c in cum if a < c < b] + [b]:
        i = int(np.searchsorted(cum, s, side="right") - 1)
        i = min(max(i, 0), len(cum) - 2)
        t = (s - cum[i]) / (cum[i + 1] - cum[i]) if cum[i + 1] > cum[i] else 0.0
        pts.append(sh[i] + t * (sh[i + 1] - sh[i]))
    return np.array(pts)


def segment_lines(segs, shapes=None, frame=None) -> dict:
    """{(route, direction, seg): {'xz': [[x, z], ...], 'll': [[lon, lat], ...]}} for the segments table."""
    from simchi.transit import stop_time as W
    from simchi.transit.interp import cumulative
    if shapes is None:
        shapes = W.representative_shapes()
    if frame is None:
        from simchi.data.cds import load_cds
        frame = load_cds().frame
    out = {}
    for (r, d), (sh, _) in shapes.items():
        sh = np.asarray(sh, float)
        cum = cumulative(sh)
        for s in segs[(segs.route == r) & (segs.direction == d)].itertuples():
            p = cut(sh, cum, s.s0, s.s1)
            lon, lat = frame.to_lonlat(p[:, 0], p[:, 1])
            out[(r, int(d), int(s.seg))] = {"xz": p.round(1).tolist(), "ll": [[round(float(a), 5), round(float(b), 5)] for a, b in zip(lon, lat)]}
    return out
