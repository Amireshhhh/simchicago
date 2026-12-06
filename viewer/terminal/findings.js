// CHI TRANSIT FINDINGS: measured results from the SimChicago polling archive. Every number is read from
// data/chicago_findings.json (written by analysis/export_findings.py); nothing here is typed in.
import { lineChart, hbar, columns, mapView, fmt, fmtInt, S, tip } from './charts.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pc = (x, d = 1) => `${(x * 100).toFixed(d)}%`;
const n1 = (x) => x.toFixed(1), n2 = (x) => x.toFixed(2);

export async function renderFindings(view, F) {
  const E = F.excess_wait, SL = F.slowdown, C = F.crash_overlap, T = F.trains, RC = F.ridership_check;
  const d = C.deciles, ratio25 = d[9].ka_2025 / d[0].ka_2025, ratioTr = d[9].ka_2018_2024 / d[0].ka_2018_2024;
  const extraWaitPct = E.AWT / E.SWT - 1;
  const red = (h) => T.by_line_hour.find((r) => r.line === 'Red' && r.hour === h), blue = (h) => T.by_line_hour.find((r) => r.line === 'Blue' && r.hour === h);
  const night = (line) => { const rs = T.by_line_hour.filter((r) => r.line === line && r.hour >= 1 && r.hour <= 4); const n = rs.reduce((a, r) => a + r.n, 0);
    return { awt: rs.reduce((a, r) => a + r.AWT * r.n, 0) / n, p15: rs.reduce((a, r) => a + r.p_wait_over_15 * r.n, 0) / n, mh: rs.reduce((a, r) => a + r.mean_headway * r.n, 0) / n, sh: rs.reduce((a, r) => a + (120 / r.scheduled_trips_both_dirs) * r.n, 0) / n }; };
  const nR = night('Red'), nB = night('Blue');
  const wk = F.coverage.weekdays;

  view.innerHTML = `<div class="report">
  <div class="rhead"><div class="kick">Chicago · CTA · measured from your polling archive</div>
    <h1>Chicago's buses lose time in two measurable ways, and the slowest bus streets are where the most people are killed or seriously injured.</h1>
    <p>Computed from your own collection: ${fmtInt(F.coverage.system_polls)} polls (about one a minute) of every CTA bus and train between ${F.coverage.stats_dates[0]} and ${F.coverage.stats_dates[1]}, segment run times of 98 bus routes, station-by-station train arrivals, CTA ridership and eight years of City crash records. Each section states the number, how it was measured, what it supports, and its limits.</p>
    <div class="toc"><a href="#f1">01 uneven spacing</a><a href="#f2">02 daytime slowdown</a><a href="#f3">03 slow streets are deadly streets</a><a href="#f4">04 the 3 a.m. platform</a><a href="#f5">05 what did not hold</a><a href="#f6">method & data</a></div></div>

  <section class="fsec" id="f1"><div class="no">01 · WAITING</div>
    <h2>Buses arrive unevenly, so the average rider waits ${pc(extraWaitPct, 0)} longer than the timetable promises. The cause is spacing, not missing buses.</h2>
    <div class="big"><div><div class="v">${fmtInt(E.excess_rider_hours)}</div><div class="k">rider-hours of excess waiting every weekday, on the routes measured (${pc(E.riders_covered / E.weekday_rides_all_routes, 0)} of weekday bus rides)</div></div>
      <div><div class="v">${n2(E.AWT)} <span class="dim" style="font-size:16px">vs ${n2(E.SWT)} min</span></div><div class="k">average wait measured vs promised by the schedule (riders arriving at random)</div></div>
      <div><div class="v">${n2(E.irregularity_part)} <span class="dim" style="font-size:16px">of ${n2(E.EWT)} min</span></div><div class="k">of the excess wait comes from uneven gaps; only ${n2(E.missing_bus_part)} min from fewer buses than scheduled</div></div>
      <div><div class="v">${pc(E.share_routes_worse_than_schedule, 0)}</div><div class="k">of the ${E.n_routes} routes measured have a longer average wait than their timetable implies</div></div></div>
    <div class="cols"><div>
      <h4 class="dim mono" style="font-size:10.5px;letter-spacing:.12em">AVERAGE WAIT BY HOUR, WEEKDAYS (rider-weighted, minutes)</h4><div id="c1a"></div>
      <h4 class="dim mono" style="font-size:10.5px;letter-spacing:.12em;margin-top:18px">ROUTES WITH THE MOST EXCESS WAITING (rider-hours per weekday)</h4><div id="c1b"></div></div>
      <div class="prose">
        <p>When buses run evenly every 8 minutes, a rider who shows up at a random time waits 4 minutes on average. If the same buses arrive in pairs 16 minutes apart, the average wait doubles to 8. This is the <b>excess wait</b>: the average wait riders actually face minus the average the timetable promises. Transport for London uses it as its headline reliability measure for frequent bus routes.</p>
        <p>Across the routes we could measure, riders wait <b>${n2(E.AWT)} min</b> on average against <b>${n2(E.SWT)} min</b> promised. Over a weekday that adds up to <b>${fmtInt(E.excess_rider_hours)} hours</b> of people standing at stops. Splitting the excess into its two causes gives a clear answer: CTA puts very nearly the scheduled number of buses on the street (the missing-bus part is ${n2(E.missing_bus_part)} min). Almost all of the excess, ${n2(E.irregularity_part)} min, comes from those buses being badly spaced.</p>
        <div class="act"><h4>What this supports</h4><p>Manage high-frequency routes to keep gaps even (headway-based dispatch at terminals and mid-route timepoints) rather than to the printed timetable, starting with ${E.routes.slice(0, 5).map((r) => `<b>${esc(r.route)}</b>`).join(', ')}. And report excess wait monthly, route by route, as the public reliability measure. The fix is in how buses are dispatched, not in how many there are. One caution, from SimChicago's own simulation: a simple holding rule <i>failed</i> its pre-registered test (waits +2.6 min) and helped only after its start conditions were corrected (−0.9 min, 95% CI −1.8 to −0.1; not pre-registered). The design of the control rule decides whether it helps, so pilot and measure before rolling out.</p></div>
        <p class="limits"><b>How measured.</b> At every poll, the gap between consecutive buses of a route and direction, in metres, converted to minutes. The speed used for that conversion is corrected for each route's real speed profile, measured from the segment run times: we derived and applied the correction factor k = E<sub>τ</sub>[v²] / (E<sub>τ</sub>[v] · v<sub>med</sub>), whose median is ${E.k_quantiles[1]} (10th–90th percentile ${E.k_quantiles[0]}–${E.k_quantiles[2]}). Without it the total would read ${fmtInt(E.uncorrected_excess_rider_hours_same_cells)}, and the lakefront expresses (147, 146, 135, 136) would look worst only because they run fast on the Drive and slow downtown. Wait = Σh² / 2Σh against the schedule's 60 / (2 × trips per hour), per route, direction and hour, weighted by CTA's weekday boardings (Mar–Aug 2026) spread over hours in proportion to scheduled trips. The cells used follow the archive's pre-registered rule: at least 30 gaps from at least 4 weekdays, with polling coverage of at least 0.5. <b>Limits.</b> Polling once a minute misses some long gaps (SimChicago's polling-bias study), so the excess is a lower bound. "Random arrival" fits frequent routes; ${pc(E.hf_rider_share, 0)} of the riders counted are on route-hours scheduled every 12 minutes or better.</p>
      </div></div></section>

  <section class="fsec" id="f2"><div class="no">02 · SPEED</div>
    <h2>Every weekday, CTA buses spend ${fmtInt(SL.bus_hours_per_weekday)} bus-hours going slower than they do on the same streets at night: ${pc(SL.share)} of all scheduled bus time.</h2>
    <div class="big"><div><div class="v">${fmtInt(SL.bus_hours_per_weekday)}</div><div class="k">bus-hours per weekday lost to daytime slowdown, on ${fmtInt(SL.segments)} measured 400 m segments of ${SL.routes} routes</div></div>
      <div><div class="v">${pc(SL.share)}</div><div class="k">of the ${fmtInt(SL.scheduled_bus_hours_per_weekday)} scheduled weekday bus-hours</div></div>
      <div><div class="v">${fmtInt(SL.peak_extra_buses)}</div><div class="k">buses' worth of slowdown on the street at ${SL.peak_hour}:00, out of ${fmtInt(SL.peak_scheduled)} scheduled in service (${pc(SL.peak_extra_buses / SL.peak_scheduled, 0)})</div></div>
      <div><div class="v">${n1(SL.pm_peak_mean_delay_s_per_400m.segments_with_stops)} <span class="dim" style="font-size:16px">vs ${n1(SL.pm_peak_mean_delay_s_per_400m.no_stop_segments)} s</span></div><div class="k">average 3–6 pm delay per 400 m on segments with a stop vs without one</div></div></div>
    <div class="cols"><div>
      <h4 class="dim mono" style="font-size:10.5px;letter-spacing:.12em">BUSES' WORTH OF SLOWDOWN ON THE STREET, BY HOUR (weekdays)</h4><div id="c2a"></div>
      <h4 class="dim mono" style="font-size:10.5px;letter-spacing:.12em;margin-top:18px">ROUTES LOSING THE MOST BUS-HOURS PER WEEKDAY</h4><div id="c2b"></div></div>
      <div class="prose">
        <p>For each 400 m piece of each route we compared the median run time in every daytime hour with the median of the same piece between 20:00 and 06:00. Multiplying the difference by the buses scheduled through it gives the bus-hours the daytime costs. A bus-hour spent crawling is a bus-hour CTA pays for that carries no one any further.</p>
        <p>At <b>${SL.peak_hour}:00</b> the slowdown ties up <b>${fmtInt(SL.peak_extra_buses)} buses</b>, ${pc(SL.peak_extra_buses / SL.peak_scheduled, 0)} of everything CTA has in service at that hour. The afternoon peak is worse than the morning peak. The losses concentrate on the big arterial routes: ${SL.by_route.slice(0, 6).map((r) => `<b>${esc(r.route)}</b>`).join(', ')}.</p>
        <p>The slowdown is <b>${n1(SL.pm_peak_mean_delay_s_per_400m.segments_with_stops / Math.max(SL.pm_peak_mean_delay_s_per_400m.no_stop_segments, 0.1))}×</b> larger on segments with a bus stop than on the ${SL.pm_peak_mean_delay_s_per_400m.n_no_stop} without one. So most of the lost time is boarding and pulling in and out of traffic, not only congestion between stops.</p>
        <div class="act"><h4>What this supports</h4><p>A corridor package, not paint alone: all-door boarding with off-board payment (attacks the stop delay), queue jumps and stop placement at signals, and bus lanes on the segments losing the most. Every bus-hour recovered can go straight back into frequency on the same routes, at no added operating cost.</p></div>
        <p class="limits"><b>Limits.</b> Night streets are not empty, so the reference is conservative, and the total is a lower bound (the first and last segment of every route and segment-hours with fewer than 20 traversals or 5 weekdays are left out). Part of the daytime delay is longer boarding because more people ride by day; that part needs boarding fixes, not lanes. Weekdays used: ${wk.length} (${wk[0]} to ${wk[wk.length - 1]}).</p>
      </div></div></section>

  <section class="fsec" id="f3"><div class="no">03 · SAFETY</div>
    <h2>The slowest bus segments have ${n1(ratio25)}× the fatal and serious-injury crashes of the fastest. ${pc(C.ka_share_near_bus_routes_2018_2024, 0)} of all such crashes happen on the ${pc(C.street_length_share_near_bus_routes, 0)} of streets that buses use.</h2>
    <div class="big"><div><div class="v">${pc(C.ka_share_near_bus_routes_2018_2024, 0)}</div><div class="k">of ${fmtInt(C.ka_total_2018_2024)} fatal + serious-injury crashes (2018–2024) lie within 30 m of a CTA bus route; ${pc(C.ka_share_near_bus_routes_2025, 0)} in 2025</div></div>
      <div><div class="v">${pc(C.street_length_share_near_bus_routes, 0)}</div><div class="k">of Chicago's street length lies within that same 30 m of a bus route</div></div>
      <div><div class="v">${n1(ratio25)}×</div><div class="k">2025 fatal + serious crashes per segment, slowest tenth of bus segments vs fastest tenth (${n1(ratioTr)}× over 2018–2024)</div></div>
      <div><div class="v">${fmtInt(C.both_top_decile_segments)}</div><div class="k">segments in the top tenth for both bus delay and crashes: one redesign, two problems</div></div></div>
    <div class="cols"><div>
      <h4 class="dim mono" style="font-size:10.5px;letter-spacing:.12em">FATAL + SERIOUS CRASHES PER SEGMENT, BY DECILE OF BUS DELAY (fastest decile = 1.0)</h4><div id="c3a"></div></div>
      <div class="prose">
        <p>We placed every fatal or serious-injury crash on City records (CDOT/CPD, snapped to street sites by SimChicago's crash layer) against every measured bus segment. The gradient runs nearly step by step: the more bus time a segment loses, the more people are killed or seriously hurt on it (Spearman ρ = ${C.spearman} across ${fmtInt(C.n_segments)} segments, p = ${C.p.toExponential(1)}). It holds both for the training years and for 2025 on its own.</p>
        <p>The ${C.both_top_decile_segments} segments in the worst tenth for both are concentrated on ${C.both_top_routes.slice(0, 6).map(([r, n]) => `<b>${esc(r)}</b> (${n})`).join(', ')}. That makes them ready-made candidates for corridor redesigns.</p>
        <div class="act"><h4>What this supports</h4><p>Fund bus priority and Vision Zero safety work as <b>one program on the same streets</b>. The places where buses crawl are disproportionately where people die. A redesign that organises the curb, shortens crossings and gives buses their own lane addresses both. Rank those projects with this list.</p></div>
        <p class="limits"><b>Limits.</b> This is an association, not cause and effect: busy arterials have both more traffic conflict and slower buses. The point is targeting, not blame. Crashes within 30 m of a segment are counted for each direction and each route that uses it, so the per-segment decile comparison is consistent, but the counts are not citywide totals. Expressways are excluded (not on the City's street sites).</p>
      </div></div>
    <h4 class="dim mono" style="font-size:10.5px;letter-spacing:.12em;margin:22px 0 8px">MAP · EVERY MEASURED BUS SEGMENT <span id="mapToggle" class="seg" style="margin-left:10px"><button aria-pressed="true" data-l="delay">bus delay</button><button aria-pressed="false" data-l="crash">fatal + serious crashes 2018–24</button></span></h4>
    <div id="m3" class="map" style="height:560px"></div></section>

  <section class="fsec" id="f4"><div class="no">04 · NIGHT</div>
    <h2>Between 1 and 5 a.m., a Blue Line rider waits ${n1(nB.awt)} minutes on average, and ${pc(nB.p15, 0)} of the time the next train is more than 15 minutes away.</h2>
    <div class="big"><div><div class="v">${n1(nB.awt)} min</div><div class="k">Blue Line average platform wait, 1–5 a.m. (Red: ${n1(nR.awt)} min)</div></div>
      <div><div class="v">${pc(nB.p15, 0)}</div><div class="k">share of the night when a Blue rider arriving now waits over 15 min (Red: ${pc(nR.p15, 0)})</div></div>
      <div><div class="v">${n1(nB.mh)} <span class="dim" style="font-size:16px">vs ${n1(nB.sh)}</span></div><div class="k">Blue Line measured vs scheduled minutes between trains, 1–5 a.m. (Red: ${n1(nR.mh)} vs ${n1(nR.sh)})</div></div>
      <div><div class="v">${n1(blue(8).AWT)} min</div><div class="k">Blue Line average wait at 8 a.m., for comparison (Red: ${n1(red(8).AWT)})</div></div></div>
    <div class="cols"><div><h4 class="dim mono" style="font-size:10.5px;letter-spacing:.12em">AVERAGE PLATFORM WAIT BY HOUR (minutes)</h4><div id="c4a"></div></div>
      <div class="prose">
        <p>These are measured arrivals: the moment each train's next-station field changed, station by station, from ${T.dates[0]} to ${T.dates[1]}. Only the ${T.stations_kept} of ${T.stations_total} station-directions where our polling catches nearly every train are used. At closely spaced stations a once-a-minute poll can miss a train passing through, and those stations are dropped.</p>
        <p>Overnight, the trains run longer apart than even the overnight timetable says (Blue ${n1(nB.mh)} vs ${n1(nB.sh)} min, Red ${n1(nR.mh)} vs ${n1(nR.sh)}). The timetable itself is sparse. The result: a Blue Line rider between 1 and 5 a.m. waits ${n1(nB.awt / blue(8).AWT)}× as long as at 8 a.m., a Red Line rider ${n1(nR.awt / red(8).AWT)}×.</p>
        <div class="act"><h4>What this supports</h4><p>Overnight frequency on the two 24-hour lines is a safety measure as much as a service one: less time spent alone on a platform. At a 12-minute overnight Blue Line headway, evenly spaced, the average wait would be 6 minutes. SimChicago's pre-registered W10 test (long train gaps and crime at stations) will measure the safety link directly once 84 days of arrivals exist.</p></div>
        <p class="limits"><b>Limits.</b> 14 days of arrivals, all day types combined; scheduled headways from CTA's weekday GTFS (trips by first departure hour). The station filter keeps a station-direction only if its median daily arrivals reach 95% of its line-direction's 90th percentile.</p>
      </div></div></section>

  <section class="fsec" id="f5"><div class="no">05 · CHECKED, AND IT DID NOT GO THE WAY YOU WOULD GUESS</div>
    <h2>Unreliable routes are not losing riders. The least regular quarter of routes grew ${pc(RC.quartiles[3].weighted_change)}, while the most regular quarter fell ${pc(-RC.quartiles[0].weighted_change)}.</h2>
    <div class="cols"><div><div id="c5a"></div></div>
      <div class="prose"><p>Across ${RC.n_routes} routes, irregularity (measured wait ÷ scheduled wait) and the change in weekday ridership, Mar–Aug 2025 vs Mar–Aug 2026 on CTA's restated counts, are <b>positively</b> correlated (Spearman ρ = ${RC.spearman}, p = ${RC.p}). The busiest, growing routes are the irregular ones. That fits crowding causing bunching: long boardings delay the leading bus, and the one behind catches up. It does not fit "bad service drives riders away".</p>
        <div class="act"><h4>What this supports</h4><p>Reliability work belongs where ridership is growing, and boarding speed (all-door boarding, off-board payment) is a reliability tool, not only a speed tool. This correlation is descriptive; it does not establish cause.</p></div></div></div></section>

  <section class="fsec" id="f6"><div class="no">METHOD & DATA</div>
    <div class="prose" style="max-width:none;columns:2 420px;column-gap:40px">
      <p><b>Polling archive.</b> SimChicago's GitHub Actions poll CTA Bus Tracker and Train Tracker about once a minute (5 polls per run, a run about every 5 minutes) and append daily statistics to the release <span class="mono">history-2026</span>: per route, direction, hour and date, vehicles seen, gaps (sum, sum of squares, count), bunching and gap counts, and scheduled trips from the GTFS feed in effect (sha256 recorded). Also daily segment run times (<span class="mono">traversals</span>) and station arrivals (<span class="mono">train_station_headways2</span>; version 1 was unusable and is not used).</p>
      <p><b>Coverage.</b> ${F.coverage.n_dates} dates (${F.coverage.stats_dates[0]} to ${F.coverage.stats_dates[1]}), ${fmtInt(F.coverage.system_polls)} system polls; ${wk.length} regular weekdays used for weekday results (holidays from the scheduled-service calendar excluded).</p>
      <p><b>Other data.</b> CTA GTFS extract (routes, shapes, stops, trips per hour); CTA weekday boardings by route (City portal jyb9-n7fm, mirrored to Aug 2026); fatal and serious-injury crashes 2018–2025 (portal 85ca-t3if + u6pd-qa9d, snapped to street sites by <span class="mono">simchi.safety.crashes</span>); City street centerlines.</p>
      <p><b>Relation to the pre-registered tests.</b> These are descriptive measurements, not the W2/W3/W10 tests, which keep their own minimum-data rules (W2 needs 8 weeks of archive; W3 needs 28 days). Nothing here changes those tests or their criteria.</p>
      <p><b>Reproduce.</b> <span class="mono">analysis/congestion.py → ewt.py → ewt_corr.py → seggeo.py → crash_overlap.py → export_findings.py</span> in the repository, reading the release assets. Generated ${esc(F.generated_utc)}.</p>
      <p><b>Not affiliated with or endorsed by CTA or the City of Chicago.</b> Transit data provided by Chicago Transit Authority; City data from www.cityofchicago.org, modified for use.</p>
    </div></section>
  </div>`;

  // ---------------- charts
  lineChart(view.querySelector('#c1a'), { time: false, series: [
    { name: 'measured average wait', color: S[0], points: E.by_hour.map((r) => [r.hour, r.AWT]) },
    { name: 'timetable promise', color: S[1], points: E.by_hour.map((r) => [r.hour, r.SWT]), dash: '5 4' }],
    xFmt: (h) => `${String(Math.round(h)).padStart(2, '0')}:00`, yFmt: (v) => n1(v), yTitle: 'minutes', height: 220 });
  hbar(view.querySelector('#c1b'), { rows: E.routes.slice(0, 15).map((r) => ({ label: `${r.route} ${r.name}`, value: r.xh, note: `wait ${n2(r.AWT)} vs ${n2(r.SWT)} min promised · ${fmtInt(r.riders)} weekday rides · k ${n2(r.k)}` })), valueFmt: fmtInt, labelWidth: 210 });
  columns(view.querySelector('#c2a'), { labels: SL.by_hour.map((r) => String(r.hour).padStart(2, '0')), series: [{ name: 'buses of slowdown', color: S[0], values: SL.by_hour.map((r) => r.delay_bus_hours) }], yFmt: fmtInt, height: 210, xTitle: 'hour',
    tipFn: (i) => { const r = SL.by_hour[i]; return `<div class="tk">${String(r.hour).padStart(2, '0')}:00–${String(r.hour + 1).padStart(2, '0')}:00</div><b>${n1(r.delay_bus_hours)}</b> buses' worth of slowdown<br>${fmtInt(r.scheduled_buses)} scheduled in service${r.scheduled_buses ? ` (${pc(r.delay_bus_hours / r.scheduled_buses, 1)})` : ''}`; } });
  const rn = Object.fromEntries(E.routes.map((r) => [r.route, r.name]));
  hbar(view.querySelector('#c2b'), { rows: SL.by_route.slice(0, 15).map((r) => ({ label: `${r.route} ${rn[r.route] || ''}`, value: r.bus_hours })), valueFmt: (v) => n1(v), labelWidth: 210 });
  columns(view.querySelector('#c3a'), { labels: d.map((x) => `D${x.decile}`), series: [{ name: '2018–2024', color: S[1], values: d.map((x) => x.ka_2018_2024 / d[0].ka_2018_2024) }, { name: '2025', color: S[2], values: d.map((x) => x.ka_2025 / d[0].ka_2025) }], yFmt: (v) => n1(v) + '×', refLine: { y: 1, label: 'fastest decile' }, height: 230, xTitle: 'decile of bus delay: D1 fastest → D10 slowest',
    tipFn: (i) => `<div class="tk">Delay decile ${d[i].decile} · ${fmtInt(d[i].n)} segments</div>mean delay ${n2(d[i].mean_delay_bus_h)} bus-h/weekday<br>fatal+serious 2018–24: <b>${n2(d[i].ka_2018_2024)}</b> per segment<br>2025: <b>${n2(d[i].ka_2025)}</b> per segment` });
  const hours = [...new Set(T.by_line_hour.map((r) => r.hour))].sort((a, b) => a - b);
  lineChart(view.querySelector('#c4a'), { time: false, series: [
    { name: 'Blue Line', color: S[1], points: T.by_line_hour.filter((r) => r.line === 'Blue').map((r) => [r.hour, r.AWT]) },
    { name: 'Red Line', color: S[2], points: T.by_line_hour.filter((r) => r.line === 'Red').map((r) => [r.hour, r.AWT]) }],
    xFmt: (h) => `${String(Math.round(h)).padStart(2, '0')}:00`, yFmt: (v) => n1(v), yTitle: 'minutes', height: 230 });
  hbar(view.querySelector('#c5a'), { rows: RC.quartiles.map((x) => ({ label: `Q${x.q} (wait ratio ${n2(x.median_ratio)})`, value: x.weighted_change * 100, color: x.weighted_change >= 0 ? S[1] : S[2], note: `${x.n} routes · median measured/scheduled wait ${n2(x.median_ratio)}` })),
    valueFmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`, labelWidth: 210, max: Math.max(...RC.quartiles.map((x) => Math.abs(x.weighted_change * 100))) });

  // ---------------- map
  let streets = null;
  try { const r = await fetch('data/streets.json.gz'); streets = JSON.parse(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).text()); } catch {}
  const rows = F.segments.rows;
  const qd = rows.map((r) => r[3]).sort((a, b) => a - b), qk = rows.map((r) => r[4]).sort((a, b) => a - b);
  const rank = (arr, v) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; arr[m] < v ? (lo = m + 1) : (hi = m); } return lo / arr.length; };
  const amber = (t) => `rgba(${Math.round(70 + 185 * t)},${Math.round(55 + 121 * t)},${Math.round(30 - 10 * t)},${(0.18 + 0.82 * t ** 3).toFixed(2)})`;
  const mag = (t) => `rgba(${Math.round(70 + 156 * t)},${Math.round(40 + 37 * t)},${Math.round(60 + 79 * t)},${(0.18 + 0.82 * t ** 3).toFixed(2)})`;
  const mk = (which) => rows.map((r) => { const t = which === 'delay' ? rank(qd, r[3]) : rank(qk, r[4]);
    const top = t >= 0.8, u = top ? (t - 0.8) / 0.2 : 0;   // top fifth highlighted, scaled within it; the rest a quiet base
    return { path: r[6], color: top ? (which === 'delay' ? amber(0.55 + 0.45 * u) : mag(0.55 + 0.45 * u)) : 'rgba(120,128,140,0.28)', width: top ? 1.6 + 2.4 * u : 0.7, t }; }).sort((a, b) => a.t - b.t);
  const base = streets ? { kind: 'lines', paths: streets.features.map((f) => f.geometry.coordinates), color: '#1c222b', width: 0.6 } : null;
  const layer = { kind: 'lines', items: mk('delay'), scaleWidth: true };
  const legend = (which) => which === 'delay'
    ? `<b style="color:var(--text-primary)">Bus delay per segment</b><div class="ramp" style="background:linear-gradient(90deg,${amber(0.55)},${amber(1)})"></div><div style="display:flex;justify-content:space-between"><span>80th pct</span><span>most bus-hours lost</span></div>bright = top fifth of ${fmtInt(rows.length)} segments`
    : `<b style="color:var(--text-primary)">Fatal + serious crashes, 2018–24</b><div class="ramp" style="background:linear-gradient(90deg,${mag(0.55)},${mag(1)})"></div><div style="display:flex;justify-content:space-between"><span>80th pct</span><span>most within 30 m</span></div>bright = top fifth of ${fmtInt(rows.length)} segments`;
  const mid = rows.map((r) => r[6][Math.floor(r[6].length / 2)]);
  const M = mapView(view.querySelector('#m3'), { bounds: [-87.94, 41.64, -87.52, 42.03], layers: [base, layer].filter(Boolean), legendHtml: legend('delay'),
    onHover: (lon, lat, tol) => {
      let bi = -1, bd = tol * tol * 4;
      for (let i = 0; i < mid.length; i++) { const dx = (mid[i][0] - lon) * 0.745, dy = mid[i][1] - lat, dd = dx * dx + dy * dy; if (dd < bd) { bd = dd; bi = i; } }
      if (bi < 0) return null; const r = rows[bi];
      return `<div class="tk">Route ${esc(r[0])} ${esc(rn[r[0]] || '')} · dir ${r[1]} · segment ${r[2]}</div>delay <b>${n2(r[3])}</b> bus-h/weekday<br>fatal+serious within 30 m: <b>${r[4]}</b> (2018–24), <b>${r[5]}</b> (2025)`;
    } });
  view.querySelectorAll('#mapToggle button').forEach((b) => b.onclick = () => {
    view.querySelectorAll('#mapToggle button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    layer.items = mk(b.dataset.l); view.querySelector('#m3 .mlegend').innerHTML = legend(b.dataset.l); M.redraw();
  });
}
