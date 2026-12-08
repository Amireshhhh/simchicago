"""Geography crosswalks: boundary layers fetched from the portals, simplified, and pinned by sha256.

data/terminal/geo_manifest.json holds, per layer, the sha256 of the portal response the layer was pinned to.
A fetched response whose hash differs is refused (the layer is left out with the reason); a layer not in the
manifest yet is built and reported as "fetched, not pinned" until its hash is committed.
"""
from __future__ import annotations

import hashlib
import json

import shapely
from shapely.geometry import mapping, shape

from simchi.paths import DATA

from . import receipts as R
from . import soda

MANIFEST = DATA / "terminal" / "geo_manifest.json"
# (city, layer): dataset id, the field that names each area, its label. Ids and fields from the catalogs.
LAYERS = {
    ("chi", "ward"): ("p293-wvbd", "ward", "Ward"),
    ("chi", "community_area"): ("igwz-8jzy", "area_numbe", "Community area"),
    ("nyc", "borough"): ("gthc-hcne", "boroname", "Borough"),
    ("nyc", "community_district"): ("5crt-au7u", "boro_cd", "Community district"),
    ("la", "council_district"): ("pxeu-7j74", "name", "Council district"),
}
NOT_ON_PORTAL = {("la", "neighborhood_council"): "LA neighborhood council boundaries are not a dataset of data.lacity.org (its catalog lists census tables by neighborhood council only)"}


def manifest() -> dict:
    return json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {}


def simplify(fc: dict, key: str, tolerance: float = 0.0001, digits: int = 5) -> dict:
    feats = []
    for f in fc.get("features", []):
        if not f.get("geometry"):
            continue
        g = shape(f["geometry"])
        if not g.is_valid:
            g = shapely.make_valid(g)
        g = g.simplify(tolerance, preserve_topology=True)
        g = shapely.set_precision(g, 10 ** -digits)
        if g.is_empty:
            continue
        name = (f.get("properties") or {}).get(key)
        feats.append({"type": "Feature", "properties": {"id": str(name).strip() if name is not None else None}, "geometry": mapping(g)})
    return {"type": "FeatureCollection", "features": feats}


def build_layer(city: str, layer: str, sha: str, request=None, pins: dict | None = None) -> dict:
    ds, key, label = LAYERS[(city, layer)]
    dom = soda.DOMAINS[city]
    url = f"https://{dom}/resource/{ds}.geojson?$limit=5000"
    body = (request or soda._request)(url)
    h = hashlib.sha256(body).hexdigest()
    pins = manifest() if pins is None else pins
    pin = pins.get(f"{city}/{layer}")
    if pin and pin != h:
        return {"city": city, "layer": layer, "badge": "Insufficient data",
                "reason": f"portal response sha256 {h[:12]} differs from the pinned {pin[:12]}: re-pin deliberately after checking the change"}
    fc = simplify(json.loads(body), key)
    rec = R.portal(dom, ds, label + " boundaries", url, soda.now_utc(), h, None, {key: ""}, "simchi.terminal.geo", sha)
    rec["pinned"] = bool(pin)
    return {"city": city, "layer": layer, "label": label, "badge": "Measured", "receipt": rec, "geojson": fc, "features": len(fc["features"])}
