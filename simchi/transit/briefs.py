"""Decision-brief findings for transit tests (registered with simchi.briefs on import)."""

import numpy as np

from simchi.briefs import Finding, register


def _fn_sections(R):
    r = R["transit/frequent_effect.json"]
    p, C = r["pooled"], r["cohorts"]
    pct = lambda b: 100 * (np.exp(b) - 1)  # noqa: E731
    cohort_lines = "\n".join(f"- Phase {k} ({len(r['treated_routes'][k])} routes: {', '.join(r['treated_routes'][k])}): "
                             f"{v['pct']:+.1f}% [{pct(v['ci95'][0]):+.1f}%, {pct(v['ci95'][1]):+.1f}%]" for k, v in C.items())
    pre = [e["difference"] for e in r["event_profile"] if e["week"] < 0]
    post = [e["difference"] for e in r["event_profile"] if e["week"] >= 0]
    return {
        "Finding": (f"Routes that joined CTA's Frequent Network (10-minute-or-better service all day) gained "
                    f"{p['pct']:+.1f}% daily boardings relative to routes that did not join, 95% interval "
                    f"[{pct(p['ci95'][0]):+.1f}%, {pct(p['ci95'][1]):+.1f}%], about {r['weekly_boardings_gained_implied']:,.0f} "
                    f"more boardings a week on the {sum(len(v) for v in r['treated_routes'].values())} routes tested."),
        "Evidence": (f"- Stacked difference in differences on CTA's restated daily route ridership (2025-01-01 to 2026-08-31), "
                     f"12 weeks before and after each joining date, {p['routes']} routes, errors clustered by route.\n{cohort_lines}\n"
                     f"- Before joining, the treated-minus-control gap averaged {np.mean(pre):+.4f} log points a week; after, "
                     f"{np.mean(post):+.4f}."),
        "What we don't know": ("- How much of the gain comes per added bus-hour: the service added on each route is not "
                               "measured here (one timetable feed), so cost-effectiveness cannot be computed yet.\n"
                               "- Whether riders are new to transit or moved from parallel routes (network-wide gain is not "
                               "measured).\n- Routes were chosen by CTA, not at random; control routes had their own service changes."),
        "Cost": "Not costed: the added vehicle-hours per route are not in reports/ (needs the timetables in effect before each joining date).",
        "Pilot proposal": ("For the next routes CTA adds to the network, publish this estimate's prediction (+"
                           f"{p['pct']:.1f}% boardings) before the change and compare with the 12 weeks after it, using the "
                           "same design."),
    }


register(Finding(
    name="frequent-network-ridership", title="Frequent service raised ridership on the routes that got it",
    reports=["transit/frequent_effect.json"],
    gate=lambda R: R["transit/frequent_effect.json"]["pass"],
    gate_label="W11, Frequent Network effect on ridership (pre-registered in simchi/transit/frequent_effect.py)",
    sections=_fn_sections,
    pilot_criterion=("The next joining routes' 12-week change, relative to non-joining routes, lies within the interval "
                     "of this estimate."),
))
