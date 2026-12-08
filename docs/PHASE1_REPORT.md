# Phase 1 report: City Terminal (Chicago, New York City, Los Angeles)

Branch `terminal-v1`, written 2026-12-08. The data shown is terminal-data commit `4a6f56a`, which the
"Terminal data" workflow built from code commit `4974761` (run 48069093460, success). The browser check results
and screenshots in `docs/screens/` come from that data and the code of this branch.

## What was built

- **Four spaces and a Sources page, for each of the three cities.**
  - **Board:** five boards per city (Streets & safety, 311 & services, Housing & permits, Transit, Data supply) and a
    findings feed. Each board has KPI tiles, resizable panels with a table view, and saved layouts. A compare mode
    shows the same board for two cities side by side.
  - **Map:** MapLibre with per-city PMTiles basemap extracts, and layers for crashes, 311 and permits. Each layer can
    be shown as H3 hexagons, a choropleth, points or clusters. A time range control can play through the months.
  - **Explore:** the pinned catalogs of all three portals (Chicago 928 datasets), typed SoQL filters, a count by
    month, and DuckDB-WASM for the downloaded files.
  - **Lab:** the exploratory CTA findings, marked Not validated; route headway gaps; and the simulation. three.js is
    loaded only in the simulation view.
  - **Sources:** every portal and dataset used, with its terms. For Chicago the terms text was read and quoted. For
    NYC and LA the page says the project owner read the terms on 2026-12-08, and no text of them is quoted.
- **Command bar.** The command bar has a ten-row grammar (`help` lists it). Every command yields a URL, and the
  URL reproduces the view.
- **Receipts.** Every number has a receipt button. The receipt gives the source dataset, the exact query, when the
  data was read, the file and its sha256, the code module and the commit. Badges are Measured or Insufficient data,
  and the latter always comes with its reason.
- **Panel counts in this build:**

  | City | Measured | Insufficient data |
  |---|---|---|
  | Chicago | 15 | 2 |
  | NYC | 12 | 3 |
  | LA | 7 | 4 |

  The findings feed has 25 cards (2026-W50).
- **Screenshots:** 44 in `docs/screens/`, in dark and light themes at 1440 px and 390 px wide. They cover Board
  (3 cities), Compare, Feed, Map (Chicago, NYC), Explore, Lab (findings, gaps, simulation) and Sources.

## Acceptance criteria

**Commands used for this section.** Build the site on the data, then run the browser checks:
```
cd viewer && TERMINAL_DATA=<terminal-data checkout>/terminal node build.mjs && node e2e/check.mjs
```
Results go to `docs/screens/checks.json`. The same checks run in the "Terminal data" workflow, step 13.

| Criterion | Result | Evidence |
|---|---|---|
| All four spaces work for all three cities | **Pass** | Matrix check: 30 pages, all 3 cities × (5 boards, feed, map, explore, lab, sources), 0 console errors, no URL changed on load. |
| Every visible number has a receipt | **Pass** | Matrix check: 0 KPIs, chart panels or cards without a receipt. A receipt was opened on each of the 24 pages that show numbers. The 6 pages with no receipt show no number: 3 Sources pages, NYC Transit, LA Transit and LA 311. |
| Command URLs reproduce views | **Pass** | `npm test` round-trips every grammar row through the URL. The matrix check loads each URL directly and checks it is unchanged. |
| Budgets pass in CI | **Pass, except one item not verifiable** | See the budget table below. |
| Screenshots reviewed | **Pass** | 44 screenshots, 0 layout issues found by the check (no clipped or overlapping text). I also viewed them myself and fixed two defects before this commit: the heat-map legend showed fractional bins, and Explore showed a portal description's raw `<b>` tags. |
| Tests pass | **Pass** | `python -m pytest -q`: 240 passed, 1 skipped. `cd viewer && npm test`: 29 of 29. CI "Tests (branches and pull requests)" succeeded on every pushed commit of the branch. |

**Budgets**

| Budget | Result | Limit |
|---|---|---|
| First useful paint, median of 3 on Fast 4G | 988 ms | 2,500 ms |
| First-load JavaScript, largest file (gzip) | 5.8 KB | — |
| Largest JavaScript file overall, MapLibre in the Map chunk, loaded only when Map opens (gzip) | 281.2 KB | 400 KB |
| three.js requested | only on `lab?view=sim`; 0 times on Board, Map, Explore and Lab | — |
| Accessibility (axe) | 0 violations on 22 pages | — |
| 60 fps with 100k points | **Not verified** | — |

The 60 fps budget cannot be measured here. The CI browser draws in software (SwiftShader, no GPU): 3.7 fps, a
figure about the software renderer, not about the page. It needs a check on a machine with a GPU.

**Phase 0 criteria, rechecked:**
- `git grep -n "/home/user"` finds nothing (exit 1).
- Both suites run from the locks in CI.

## What could not be done, and why

- **Panels that show no number.** Each one says why on the page.
  - **Portal errors in this build (HTTP 503).** Chicago 311 monthly volume, NYC 311 by area, and the Chicago permits
    map layer. They come back when a later build gets a response. Before this run, five 311 panels failed this way.
    Querying one month at a time fixed four of them; the fifth, Chicago's 311 volume, failed again in this build.
  - **Not published by the city:**
    - NYC and LA have no unit-change field in their permits data.
    - LA's crash data has no injury severity field.
    - LA has no current 311 dataset on its portal.
  - **Not run yet:**
    - Chicago "delivered service" waits for pre-registered test W2, which can run on 2027-01-09 at the earliest.
    - Transit boards for NYC and LA are not built yet; Chicago came first.
- **Terms.** The NYC and LA terms pages could not be fetched from the build environment, so no text of them is
  quoted. The LA terms link is the portal home page, https://data.lacity.org, not a page for the terms themselves.
- **LA neighborhood council boundaries** are not on the LA portal, so LA maps use the 15 council districts.
- **The frontend-design skill was not available.** The dataviz skill was used for the charts.

## Owner decisions still open

1. **Hosting.** The site is on GitHub Pages from `main`, and the data is on the `terminal-data` branch. See
   `docs/HOSTING.md`.
2. **Data licences.** Chicago's terms are quoted; NYC's and LA's are marked as read by you. The exact URL of LA's
   terms page is also needed.
3. **CTA data in git history.** It stays there, because the history was not rewritten. Removing it needs your
   decision.
4. **`ARCHIVE_RAW`, and the purpose clause of the CTA terms** (`docs/CTA_TERMS.md`).
5. **`SOCRATA_APP_TOKEN`.** An app token raises the portals' rate limits. Whether it would stop the 503s above is
   unknown.
6. **A schedule for the "Terminal data" workflow.** Today it runs only on pushes to `terminal-v1`, so after the
   merge the data is not refreshed until it is scheduled or run by hand.
