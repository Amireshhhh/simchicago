# City Terminal: design specification

Written before the code. Where the code and this document disagree, the code is wrong or this document is
updated in the same commit.

## 1. Purpose and rules

A terminal for the open-data portals of Chicago, New York City and Los Angeles: find a dataset, see what it
says, put it on a map, compare cities. Findings on Chicago transit stay in the Lab until validated.

Rules every screen obeys:

1. **No typed numbers.** Every figure on screen is computed by code in the repository from pinned or fetched
   data, and carries a receipt (section 5).
2. **Five badges only** (section 4). *Exploratory* never appears in Board, Map or Explore.
3. **Descriptive language unless a causal test passed.** The findings feed rejects "causes", "leads to",
   "kills", "drives" (and their inflections) on any item without a passed pre-registered causal test.
4. **Simulated numbers only in the Lab**, badged *Simulated*.
5. **Nothing loads before it is needed.** The 3D renderer (three.js) loads only in the Lab; the map stack only
   in Map; DuckDB-WASM only when Explore aggregates a precomputed table.

## 2. Information architecture

Four working spaces (Board, Map, Explore, Lab) and a Sources page (every portal and dataset used, and each source's
terms of use as far as they were read: `data/terminal/terms.toml`), switched by tabs, `Alt+1..5`, or the command bar. The city is a second, independent selector
(CHI, NYC, LA) shown in the top bar.

| space | job | content |
|---|---|---|
| **Board** | what is happening in this city | five boards (section 7); each panel is one finding: a title that states the finding, a chart, units, source, receipt |
| **Map** | where | MapLibre GL basemap (self-hosted PMTiles) with deck.gl layers: H3 hexagons, choropleths, clusters, lines, vehicle trails; layer stack, time slider, inspector, split view |
| **Explore** | any dataset | catalog of every dataset of the three portals, typed filters, live SODA queries, charts, table; precomputed aggregates through DuckDB-WASM |
| **Lab** | not validated / simulated | the simulation as it is (badge *Simulated*), the exploratory CTA findings under the "not validated" banner |

Layout: top bar (brand, city selector, space tabs, command bar, theme toggle, clock); a resizable panel grid
(CSS grid, drag handles between panels, keyboard resize with `Shift+arrows`); an inspector drawer on the right
(receipt, table, field metadata of the focused panel); status bar at the bottom (data timestamp, query, errors).
Layouts are saved per space in `localStorage` (inside `try/catch`: private windows and blocked storage fall back
to the default layout). Below 900 px wide the grid becomes a single column and the inspector a bottom sheet.

## 3. Command bar

Opened with `/` or `Ctrl+K` (`Cmd+K` on macOS). Grammar (case-insensitive; `..` is an inclusive range):

| command | effect |
|---|---|
| `chi`, `nyc`, `la` | switch city, keep the space |
| `compare chi nyc` | Board in split view, same board for both cities |
| `map crashes 2024..2025 hex` | Map: crash layer of the current city, years 2024-2025, H3 hexagons (`hex`, `choropleth`, `points`, `cluster`) |
| `map 311 rodents ward` | Map: 311 requests whose type matches "rodent", choropleth by ward (Chicago) / community board (NYC) / council district (LA) |
| `route 66 gaps 30d` | Lab: the exploratory headway gaps of CTA route 66 over the last 30 days of archive (gap: headway longer than `simchi.transit.reliability.GAP` times the date's scheduled headway; `simchi/findings/cta/gaps.py`) |
| `ds <id>` | Explore: open dataset `<id>` of the current city (`abcd-1234`) |
| `ds search <words>` | Explore: catalog search across the three cities |
| `find <topic>` | findings feed filtered by topic |
| `sources` | Sources: the portals and datasets behind every number, and their terms of use |
| `help` | the command list |

Unknown input falls back to `ds search`. Every state is a URL (`#/<city>/<space>/...?...`): copy the address
bar to share exactly what is on screen. Keys: `/` or `Ctrl+K` command bar; `Esc` closes the bar, drawer or
tooltip, in that order; arrow keys move focus between panels; `Enter` opens the focused panel in the inspector;
`Alt+1..4` spaces; `Alt+Shift+1..3` cities; `t` toggles the table view of the focused chart.

The parser is a pure function (`viewer/terminal/src/command.js`) with unit tests for every row above.

## 4. Badges

| badge | meaning | where |
|---|---|---|
| **Measured** | computed from an official dataset as published; no test involved | everywhere |
| **Pre-registered pass** | a test committed before its data were read, and passed | everywhere |
| **Pre-registered fail** | the same, failed; shown as prominently as a pass | everywhere |
| **Exploratory** | computed, not validated | Lab only |
| **Insufficient data** | the minimum fixed in advance is not met; no number is shown | everywhere |

Lab additionally labels simulation output *Simulated*. No other badge exists; a test rejects any other value.

## 5. Receipts

Every number carries a receipt, opened from the number, the panel menu, or `Enter`:

```
dataset      85ca-t3if, Traffic Crashes - Crashes, data.cityofchicago.org/d/85ca-t3if
query        $select=date_trunc_ym(crash_date) AS m, count(*) ... (exact SoQL, no token)
data as of   rowsUpdatedAt of the dataset when fetched
fetched      2026-12-08T09:41:07Z, sha256 of the response bytes
fields       crash_date: "<portal column description>" (or "the portal gives no description")
code         simchi.terminal.boards.streets, commit <sha>
badge        Measured
```

For pinned files (mirrors, crosswalks, basemaps) `fetched` is replaced by the file's path and sha256 as pinned in
the repository. A test rejects any panel or finding without a complete receipt.

## 6. Visual system

- **Themes:** dark default and a true light theme (its own steps, not an inversion), toggled with the button or
  `prefers-color-scheme` when the user has not chosen.
- **Surfaces:** dark page `#090b0e`, panel `#11151b`, raised `#171c24`; light page `#f4f5f7`, panel `#ffffff`.
- **Ink:** dark primary `#e8eaed`, secondary `#9aa3ad`; light primary `#191919`, secondary `#5b6370`. Both pairs
  meet WCAG AA (4.5:1) on their panels (tested with axe-core).
- **Accent:** amber `#d28e05` (dark) / `#9a6700` (light) for focus rings and the active tab only.
- **Series colours** (validated with the dataviz validator against these panel surfaces, all pairs, max three
  series per chart): dark `#338ced`, `#e76624`, `#00a888`; light `#257de0`, `#f47230`, `#00b894`. The light set
  warns below 3:1 contrast: every chart therefore has direct labels and a table view. Sequential: one blue ramp.
  Status colours (good, warning, serious, critical) are reserved and always carry an icon and a label.
- **Type:** Inter (variable) for UI, IBM Plex Mono for codes, ids and queries; both OFL, self-hosted through
  @fontsource. Tabular numerals (`font-variant-numeric: tabular-nums`) in tables, axes and tickers.
- **Charts:** SVG; 2 px lines, thin bars with 2 px gaps, recessive grid, one y-axis, at most three series.
  Every chart has: a title that states the finding, units, source line, hover tooltip (crosshair on lines),
  and a "view table" toggle. Stat tiles for single numbers.

### 6a. Tokens

| token | value |
|---|---|
| type scale (px, Inter) | 11 caption · 12 label · 13 body · 15 panel title · 18 board title · 28 KPI value |
| mono (IBM Plex Mono) | 12 for ids, queries, commands, tickers |
| line height | 1.35 body, 1.15 KPI |
| spacing (px) | 2 · 4 · 8 · 12 · 16 · 24 · 32 |
| radius (px) | 2 marks · 4 controls · 6 panels |
| borders | 1 px hairline: dark `#232a33`, light `#dfe3e8` |
| focus ring | 2 px accent, 2 px offset |
| panel grid | 12 columns, 8 px gutters, row unit 88 px; panels snap to whole cells; min panel 3 × 2 cells |
| motion | 120 ms ease-out for panels and drawers; none under `prefers-reduced-motion` |

### 6b. Component inventory

Top bar · city selector · space tabs · command bar with autocomplete list · ticker · KPI tile · panel (title,
badge, menu: receipt, table, open in Explore, full screen) · badge · receipt sheet · status line · inspector
drawer / bottom sheet · line chart (crosshair) · column chart · horizontal bar chart · heat grid (hour ×
weekday) · stat tile · data table (sortable, tabular numerals) · filter chips with typed editors · catalog list
· layer stack (toggle, reorder, opacity, filter, legend with units) · time slider (play, speed, range) · map
inspector · split-view divider · banner (Lab) · empty / insufficient-data state · error state · help sheet.

## 7. Boards

Each board is a list of panels computed server-side (Python, `simchi/terminal/boards/`) at build time into
`terminal/data/<city>/<board>.json`. A panel whose dataset is absent from the city's catalog, or whose query
fails, shows *Insufficient data* with the reason; a board a city does not publish at all says "not published by this city" (with the catalog date it was checked against). Nothing is invented. Dataset ids and fields below were read
from the committed catalogs (`data/portal/catalog*.json.gz`).

| board | Chicago | New York City | Los Angeles |
|---|---|---|---|
| Streets & safety | `85ca-t3if` crashes: monthly crashes, killed or incapacitating injuries (`injuries_fatal`, `injuries_incapacitating`), by hour × weekday, top primary causes | `h9gi-nx95` collisions: monthly, persons killed and injured, by borough | `d5tf-ez2w` traffic collisions: monthly, by area (the catalog marks it overdue: shown) |
| 311 & services | `v6vf-nfxy`: monthly requests, top `sr_type`, median days to close (`closed_date - created_date`) | `erm2-nwe9`: monthly, top `complaint_type`, median days to close | no current 311 service-request dataset in the catalog: "not published by this city" with the catalog date |
| Housing & permits | `ydr8-5enu`: permits per month, median `processing_time` (meaning read from the portal at build), by `permit_type` | `rbx6-tga4` approved permits: per month, days from `approved_date` to `issued_date` | `pi9x-tg5x`: permits per month, days from `submitted_date` to `issue_date` |
| Transit (Chicago only) | CTA ridership mirror (pinned): weekday bus and 'L' rides; findings board (pre-registered pass/fail) | — | — |
| Data supply | catalog: datasets on schedule, late, overdue; most viewed; recently updated | same | same |

Map layers, per city: crashes (points, clusters, H3 hexagons, choropleth by ward / borough / area), 311
requests by type, permits; Chicago adds CTA routes and the live vehicle snapshot with trails (the polls in the
published snapshot, `live/latest.json`, placed with the UTM inverse in `viewer/src/core.js`).

Map file formats (written by `simchi.terminal.build`): crash points as little-endian float32 records
`[lon, lat, month index, serious]` (`crashes_points.f32`, read without a Parquet reader so the Map never loads
DuckDB), H3 counts per resolution 7-9 and month (`crashes_hex.json`), area tables as indexed rows
(`<kind>_areas.json`); the same tables as Parquet for Explore. Clusters are circles at H3 cell centres one
resolution coarser than the hexagon view. Crash choropleths are computed in the browser (point in polygon with
bounding-box prefilter). Colour bins: four steps on the square root of the count, one maximum over every visible
map (split view: the selected period and the period of the same length before it, cameras locked).

## 8. Data architecture

- **Precomputed aggregates** (build time, Python, server-side): `simchi.terminal` queries each portal through one
  SODA adapter (`simchi/terminal/soda.py`): typed filter validation, the Socrata app token from the
  `SOCRATA_APP_TOKEN` secret sent as `X-App-Token` and never written to any file, retries with backoff, response
  sha256 and timestamps for the receipt. Output: JSON for panels; Parquet for tables Explore aggregates
  further in DuckDB-WASM.
- **Live queries** (Explore, browser): the same SoQL builder in JavaScript (`viewer/terminal/src/soql.js`), with
  typed validation (a number filter that is not a finite number is refused with a message, never sent as NaN),
  no token (the token is server-side only), results cached per URL, errors shown in the status bar.
- **Geography crosswalks** (Chicago wards and community areas; NYC boroughs and community districts; LA council
  districts and neighborhood councils) are
  fetched once, simplified, and pinned by sha256 in `data/terminal/geo_manifest.json`; the build refuses a file
  whose hash differs.
- **Basemap:** Protomaps PMTiles extract per city (OpenStreetMap data, attribution "© OpenStreetMap
  contributors", linked to https://www.openstreetmap.org/copyright, always visible and never collapsed behind a button; the OSMF attribution guideline could not be read from the build environment on 2026-12-08, so this wording must be checked against it before launch), served from the site itself through the `pmtiles://` protocol; glyphs
  self-hosted. Pinned by sha256 in the same manifest. Where no extract is available the map draws the city's
  street centerlines from the repository (Chicago) and says so.
- **Basemap licence (read 2026-12-08 from https://github.com/protomaps/basemaps, README section
  "Licensing and Attribution Guidelines", verbatim):** "The tilesets that power the Protomaps basemap are Produced
  Works of the OpenStreetMap dataset under the Open Database License. Web maps and native apps that use this
  Produced Work must visibly attribute © OpenStreetMap - for example, in the corner of the map display." and "If you
  distribute a modified “fork” of these basemap styles or tilesets, or provide a tiles API based on them, you must
  name your product or service something different from Protomaps. Free and unmodified redistributions of tiles and
  styles are permitted to use the name." The terminal serves unmodified per-city extracts and shows the
  attribution in the corner of every map.

## 9. Performance budgets (checked in CI with Playwright)

| budget | limit | how measured |
|---|---|---|
| first useful paint, Board | < 2.5 s on Fast 4G | the DevTools "Fast 4G" preset (front_end/core/sdk/NetworkManager.ts: download 9 Mbit/s × 0.9, upload 1.5 Mbit/s × 0.9, latency 165 ms) applied through the Chrome DevTools Protocol, empty cache, no CPU throttling; time until the first panel's chart is in the DOM |
| map frame rate | 60 fps median with 100,000 points | `terminal/perf.html`: deck.gl ScatterplotLayer over MapLibre, `requestAnimationFrame` intervals over 5 s of panning. Meaningful only with a GPU: when the browser renders WebGL in software (SwiftShader, llvmpipe: GitHub-hosted runners and headless containers) the number is recorded under `not_verified`, not as a pass or a fail |
| JS bundle size | no bundle > 400 KB gzip | esbuild metafile, gzip level 9 |
| 3D only in Lab | three.js never requested outside the Lab | Playwright network log per space |

## 10. Accessibility

WCAG 2.2 AA: contrast (axe-core in CI, both themes), full keyboard operation (section 3), visible focus
rings, `aria-live` status for query results, every chart with a text title and a table view, reduced motion
respected (`prefers-reduced-motion` stops the ticker and map animations), touch targets ≥ 44 px on narrow
screens.

## 11. Screens

Playwright writes `docs/screens/<space>-<city>-<theme>-<width>.png` at 1440×900 and 390×844 in both themes.

## 12. Out of scope

Predictive models, forecasting, new simulation models, paid tiers.
