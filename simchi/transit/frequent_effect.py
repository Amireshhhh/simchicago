"""Did the Frequent Network raise bus ridership? W11 (python -m simchi.transit.frequent_effect).

PRE-REGISTERED DESIGN, W11 (committed as "W11 pre-registration" before any code compared ridership
by Frequent Network status or timing)

What has been seen: the route-level daily ridership mirror (data/raw/mirror/bus_route_daily.csv.gz,
2024-01-01 .. 2026-08-31) was read for W1 (each route's mean weekday rides in 2025 and in 2026), the
crowding forecasts and the Insights ridership charts. No statistic split by Frequent Network
membership or join date has been computed. Reads go through the confirm lane (simchi.lanes).

COHORTS (data/frequent_network.toml; CTA's announced join dates)
  A  2025-03-23  J14, 34, 47, 54, 60, 63, 79, 95
  C  2025-08-17  53, 55, 77, 82
  D  2025-12-21  9, 12, 72, 81
  Excluded: 4, 20, 49, 66 (join date not published; neither treated nor control) and, as treated,
  35, 74, 85 (joined 2026-08-23: under two weeks of data after it).
  Controls for a cohort: CTA bus routes in the mirror that are not Frequent Network routes, plus
  routes not yet joined by the end of that cohort's window (35, 74, 85 and 8, which joins in
  December 2026).

DATA AND WINDOWS
  Outcome: log(daily boardings) per route and day (all day types), CTA's restated counts only:
  no day before 2025-01-01 (the APC method break, W1). Route-days with zero or missing boardings are
  dropped. Cohort g: pre = [max(g - 84 days, 2025-01-01), g - 1], post = [g, g + 83 days].

MODEL (stacked difference in differences)
  Stack the cohorts' windows; y = b x treated x post + (cohort x route x day type) fixed effects +
  (cohort x date) fixed effects + error, OLS after removing the fixed effects; standard errors
  clustered by route (CR1; a route in several stacks is one cluster), 95% interval with t(G-1).
  PASS: b > 0 and its 95% interval excludes 0.
  Reported, not criteria: b per cohort (same model on one cohort), the implied % change
  100 (e^b - 1), the implied weekly boardings gained on the treated routes over their pre-period mean
  (as context next to CTA's statement of 85,000 more weekly rides; not a test of that statement),
  and the weekly event-time profile (treated minus control mean log rides, weeks -12 .. +11).

LIMITS stated in advance
  Joining the network came with more service; the estimate is the effect of the whole change
  (frequency and, for #53, a route extension on the same day), not of frequency per bus-hour, which
  is not measured here (one GTFS feed). Control routes had their own service changes (CTA's releases
  list extensions and added service on other routes on the same dates). Routes were chosen by CTA,
  not at random; parallel pre-trends are an assumption, shown by the event-time profile.
"""

from __future__ import annotations  # noqa: E402  (after the pre-registration docstring)

import json
import sys

import numpy as np
import pandas as pd
from scipy.stats import t as student_t

from simchi.paths import REPORTS

METHOD_BREAK = "2025-01-01"
COHORTS = {"A": ("2025-03-23", ["J14", "34", "47", "54", "60", "63", "79", "95"]),
           "C": ("2025-08-17", ["53", "55", "77", "82"]),
           "D": ("2025-12-21", ["9", "12", "72", "81"])}
EXCLUDED = {"4", "20", "49", "66"}
LATE = {"35": "2026-08-23", "74": "2026-08-23", "85": "2026-08-23", "8": "2026-12-01"}
PRE_DAYS, POST_DAYS = 84, 84


def windows(g: str) -> tuple:
    g = pd.Timestamp(g)
    return max(g - pd.Timedelta(days=PRE_DAYS), pd.Timestamp(METHOD_BREAK)), g - pd.Timedelta(days=1), g, g + pd.Timedelta(days=POST_DAYS - 1)


def stack(df: pd.DataFrame, cohorts=COHORTS, excluded=EXCLUDED, late=LATE) -> pd.DataFrame:
    """df: route (id), date, daytype, rides. Returns the stacked cohort panel."""
    fn = {r for _, rs in cohorts.values() for r in rs} | set(excluded) | set(late)
    d = df[(df["rides"] > 0) & (df["date"] >= pd.Timestamp(METHOD_BREAK))].copy()
    parts = []
    for c, (g, routes) in cohorts.items():
        p0, p1, q0, q1 = windows(g)
        ctrl = {r for r in d["id"].unique() if r not in fn} | {r for r, j in late.items() if pd.Timestamp(j) > q1}
        w = d[(d["date"] >= p0) & (d["date"] <= q1) & (d["id"].isin(set(routes) | ctrl))].copy()
        w["cohort"] = c
        w["treated"] = w["id"].isin(routes).astype(int)
        w["post"] = (w["date"] >= q0).astype(int)
        w["week"] = ((w["date"] - pd.Timestamp(g)).dt.days // 7).astype(int)
        parts.append(w)
    S = pd.concat(parts, ignore_index=True)
    S["y"] = np.log(S["rides"].astype(float))
    return S


def estimate(S: pd.DataFrame) -> dict:
    from simchi.safety.lights import twoway_demean
    a = pd.factorize(S["cohort"] + "|" + S["id"].astype(str) + "|" + S["daytype"].astype(str))[0]
    b = pd.factorize(S["cohort"] + "|" + S["date"].dt.strftime("%Y-%m-%d"))[0]
    x = (S["treated"] * S["post"]).to_numpy(float)
    Z = twoway_demean(np.column_stack([S["y"].to_numpy(float), x]), a, b)
    y, xd = Z[:, 0], Z[:, 1]
    beta = float((xd @ y) / (xd @ xd))
    e = y - beta * xd
    cl = pd.factorize(S["id"])[0]
    G = cl.max() + 1
    u = np.bincount(cl, weights=xd * e, minlength=G)
    n, k = len(y), 1 + (a.max() + 1) + (b.max() + 1)
    c = G / (G - 1) * (n - 1) / max(n - k, 1)
    se = float(np.sqrt(c * (u @ u)) / (xd @ xd))
    q = float(student_t.ppf(0.975, G - 1))
    return {"b": beta, "se": se, "ci95": [beta - q * se, beta + q * se], "pct": 100 * (np.exp(beta) - 1),
            "routes": int(G), "treated_routes": int(S.loc[S["treated"] == 1, "id"].nunique()), "rows": int(n)}


def event_profile(S: pd.DataFrame) -> list:
    """Weekly treated-minus-control mean of log rides net of each route-day-type's pre-period mean."""
    base = S[S["post"] == 0].groupby(["cohort", "id", "daytype"])["y"].mean().rename("base")
    T = S.join(base, on=["cohort", "id", "daytype"])
    T["r"] = T["y"] - T["base"]
    m = T.groupby(["week", "treated"])["r"].mean().unstack()
    return [{"week": int(w), "difference": float(r.get(1, np.nan) - r.get(0, np.nan))} for w, r in m.iterrows() if -12 <= w <= 11]


def weekly_gain(S: pd.DataFrame, cohort_b: dict) -> float:
    """Implied weekly boardings gained: per cohort, treated routes' pre-period mean daily rides x 7 x (e^b - 1)."""
    tot = 0.0
    for c, bc in cohort_b.items():
        pre = S[(S["cohort"] == c) & (S["treated"] == 1) & (S["post"] == 0)]
        tot += pre.groupby("id")["rides"].mean().sum() * 7 * (np.exp(bc) - 1)
    return float(tot)


def load() -> pd.DataFrame:
    from simchi.lanes import Lane
    from simchi.transit.ridership import load_observed
    lane = Lane("confirm", "simchi.transit.frequent_effect")

    def fetch(a, b):
        df = load_observed("bus")
        df = df[(df["date"] >= pd.Timestamp(a)) & (df["date"] <= pd.Timestamp(b))]
        return df.assign(id=df["id"].astype(str))
    return lane.read("bus_route_daily", "date", METHOD_BREAK, "2026-08-31", fetch)


def run() -> dict:
    df = load()
    S = stack(df)
    out = {"design": "W11 pre-registration, docstring of simchi/transit/frequent_effect.py (commit e4c786c)",
           "pooled": estimate(S), "cohorts": {}}
    for c in COHORTS:
        out["cohorts"][c] = estimate(S[S["cohort"] == c])
    out["pass"] = bool(out["pooled"]["b"] > 0 and out["pooled"]["ci95"][0] > 0)
    out["weekly_boardings_gained_implied"] = weekly_gain(S, {c: v["b"] for c, v in out["cohorts"].items()})
    out["event_profile"] = event_profile(S)
    out["treated_routes"] = {c: COHORTS[c][1] for c in COHORTS}
    return out


def main(argv=None):
    out = run()
    (REPORTS / "transit").mkdir(parents=True, exist_ok=True)
    (REPORTS / "transit" / "frequent_effect.json").write_text(json.dumps(out, indent=1, default=float))
    p = out["pooled"]
    print(f"pooled b {p['b']:.4f} [{p['ci95'][0]:.4f}, {p['ci95'][1]:.4f}] = {p['pct']:+.1f}%  ->", "PASS" if out["pass"] else "FAIL")
    for c, v in out["cohorts"].items():
        print(c, f"{v['b']:.4f} [{v['ci95'][0]:.4f}, {v['ci95'][1]:.4f}] {v['pct']:+.1f}% treated {v['treated_routes']} of {v['routes']} routes")
    print("implied weekly boardings gained", round(out["weekly_boardings_gained_implied"]))


if __name__ == "__main__":
    main(sys.argv[1:])
