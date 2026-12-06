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
