# Services and 3D map evaluation, December 14

## Scope and method

The target was the installed APM 0.20.6 app in main staging, with telemetry
from the homelab OpenTelemetry Demo 3.2.0. The initial inventory returned
17 services, 1,877 metric names and 22 flags. All flags were off. The
inventory reported no unavailable sources. No individual spans, chat
transcripts or credentials are included here.

The [runbook](../../FAILURE-SCENARIOS.md) describes the live commands.
The runner used one fault at a time, verified the flag after activation
and restoration, and allowed ten minutes for recovery. Automatic incident
closures were disabled. Existing incidents can therefore overlap with these tests.
Alert and incident evidence must be newer than the injection to count.
The Investigator check scores the final conclusion against a predefined
pattern. A match alone does not establish a correct diagnosis.

## Changes and observations

- The original eight read-only checks passed. All twelve expanded checks
  passed in the installed app, including Services triage, all evidence
  views, the metric pivot, 3D preview and selection, callers, placement
  and the return to service details.
- Select the 15-minute range after navigation completes. A picker on the
  previous page could already read 15 minutes while the destination
  defaulted to an hour. In the first ad exercise, Services showed 0.67%
  errors over an hour and 3.77% over 15 minutes. The 3D inspector agreed
  with the short window.
- The first ad run passed 11 of 14 checks on the first sample, including
  the failed trace and map, and the Investigator matched. The issue,
  service badge and active alert were visible on a targeted recheck.
  The saved evaluator reported pending at 08:51 UTC and firing at 08:56.
  The flag was restored at 09:00:55. Interrupting the subsequent cooldown
  to load the harness fix lost the original CLI rollup. The runner now
  preserves completed cases on interruption and labels late detections.
- The Services table dropped a previously busy service if its counter
  series disappeared. A local regression test reproduced the omission.
  The candidate applies the existing map silence rule when other traffic
  is present, leaves absent measurements blank and invalidates cached
  metric reads on manual refresh. An empty response for the whole fleet
  stays an empty state. A second test exercises recovery.
- In a private browser, removing one previously busy service from the
  current counter response reproduced the dropped row on installed 0.20.6
  while 15 peers remained. With local 0.20.7 assets in the same host, the
  service stayed visible as Silent and recovered on the first refresh.
  This simulated a missing series without changing telemetry or deploying
  an app.
- On two installed runs the 3D inspector selected recommendation but the
  label was hidden. Its four candidate positions collided with other nodes.
  A 20-service browser fixture reproduced this. The selected service now
  uses the nearest free grid position with a line back to the node when
  all four positions are blocked. The same private browser check with
  candidate assets verified the preview, inspector and Callers view on
  the live graph with 120 requests, 0.00% errors and 63.91 ms p95.
  A separate fixture caught a missing p95 displayed as zero on the label
  and in the prior period. Missing values now stay blank or show a dash.

### Local browser fixtures

These screenshots use simulated data. The dense fixture deliberately
omits latency and edges.

![Services retains a silent service](screenshots/2026-12-14-live-service-map-eval/silent.png)

![Selected label in a dense 3D map](screenshots/2026-12-14-live-service-map-eval/selected-service.png)

## Live results

Counts below separate UI and Search checks from the original Investigator
pattern match. The running process kept its initial scenario declarations.
Follow-up checks are recorded separately from those results.

The 13-case batch on `63a5d89` took 6 h 35 min. It scored twelve,
skipped one, passed four completely and exited nonzero. Its raw mean
of 0.70 includes two invalid injections and permissive Investigator
patterns. Use the individual results below for triage. International
shipping ran separately.

| Exercise | Checks | Investigator | Evidence |
|---|---:|---|---|
| `intlShippingSlowdown` | 1/1 | — | Slow ship-order requests and shipping p99 increase verified. |
| `cartFailure` | 15/15 | Match | Badge and active alert were late. Both appeared on recheck after the firing event. |
| `adHighCpu` | 1/3 | Miss | The plotted duration passed. Both absolute latency thresholds failed. See the targeted checks below. |
| `failedReadinessProbe` | 0/14 | Match | No observed exposure. Exclude this case from product scoring. |
| `kafkaQueueProblems` | 3/3 | Match | Rising p99, slow trace class and duration plot. |
| `loadGeneratorFloodHomepage` | 2/2 | — | Rate increase and request chart. |
| `adManualGc` | 2/3 | Match | P99 and duration passed. The root-service assumption missed downstream calls. |
| `paymentFailure` | 15/15 | Match | Failed traces, 3D errors, alert history and incident checks passed. |
| `productCatalogFailure` (initial) | 4/14 | Match | The flag did not inject the intended errors. Exclude this attempt. |
| `productCatalogFailure` (corrected) | 14/14 | Miss | 554 of 2,680 calls in a seven-minute sample contained the injected failure. No matches in 2,360 calls after recovery. |
| `emailMemoryLeak` | 2/12 | Match | P95 rose and the duration plot rendered. No corresponding alert or incident. |
| `paymentUnreachable` | 13/14 | Match | Traffic drop fired. The badge was missing and the service disappeared on recheck. |
| `recommendationCacheFailure` | 2/12 | Match | Error chart and latest state passed. The state was Pending, with no firing event or incident. |
| `adFailure` (repeat) | 10/14 | Match | Firing, failed trace, 3D error rate and incident state passed. The badge and active alert were late. Four more checks passed manually after the timeout. |

The agent slowdown was ineligible on both attempts because the agent
had no inbound traffic in the previous 15 minutes. The old LLM rate
limit flag was absent. The passive leak fingerprint lacked sufficient
coverage or a sustained six-hour increase. Along with the unexposed
readiness case, these leave four of sixteen default scenarios without
a valid test of the product.

### Targeted checks

- CPU pressure increased JVM utilization from 0.014% to about 30% on
  the 15-minute read. The Services row showed 1.8 ms p95 and 2.4 ms p99,
  both below the old fixture cutoffs. The revised checks passed against
  the same fault window using the two positive comparison chips. The
  product thresholds stayed unchanged. The Investigator tool description
  assumed dotted names. Using the framework's catalog, metadata, labels
  and scoped gauge read located the native CPU signal. A second live
  exercise with the candidate passed all four revised checks including
  a measured 3D latency. A separate Investigator replay in the same
  recent window made four service-scoped CPU reads and concluded that
  JVM CPU was involved. This is a targeted pass, separate from the
  original installed miss.
- From 10:00:51 through 10:38:17 UTC, checkout made 2,366 calls to cart
  with zero failures. Cart processed 9,473 server spans. The new exposure
  check returned 510 calls and zero failures during the exercise and
  correctly declined to score it. The flag alone cannot establish an
  outage.
- Of 70 ad server spans above 100 ms in a six-minute GC sample, 69
  were downstream. The global slow classes group by trace root. The
  revised checks found the increase on both Services and the detail
  header, the plotted duration and a trace containing the service.
  The updated GC and CPU patterns reject simple repetitions of the
  question. Earlier model scores used the original patterns.
- In the initial catalog run, 2,719 calls did not show the injected
  failure. Changing the default left both branches of the demo's
  targeting rule off. The runner and manual CLI now change only the
  matching product branch on targeted installations. The runner verifies
  the actual failure signature and checks for concurrent changes before
  restoring the flag. The corrected live run passed every non-AI check.
  The installed Investigator completed without a matching conclusion.
  A first candidate-browser replay timed out with the browser problem
  described below. A corrected historical replay still timed out
  after 410 seconds. The catalog diagnosis remains unresolved.
- Email p95 rose from roughly 3 to 5 ms in the sampled spans. Traffic
  continued and there were no observed errors. A latency change this small
  is below the existing 100 ms service threshold. No direct evidence
  established an out-of-memory event. A matching AI answer alone is
  insufficient evidence.
- Payment went from pending at 13:46 to firing for a traffic drop at
  13:51, then had no evaluation row at 13:56. The only remaining spans
  were two 600-second idle streams. The evaluator excluded long streams
  from request counts but included them in service presence and fleet
  size. Replaying 13:41–13:56 **without the export** returned no row
  before the change and one silent row with zero current requests and
  922 previous requests afterward. The replay tested detection only.
  The saved evaluator and real badge still need an installed rerun.
- From 14:16 through 14:31, recommendation recorded 486 spans, zero
  errors and 72.91 ms p95. Services showed a large increase in the
  one-hour view. After 30 minutes both sides of the 15-minute comparison
  contained the fault. The revised scenario samples at 12 minutes and
  requires an increase in either p95 or error rate, two detail plots and
  a measured 3D p95. The evaluator reported Pending at 14:56 and healthy
  at 15:01. A single bad sample did not satisfy the debounce rule.
  Report labels now distinguish active state (Pending or Firing) from a
  durable firing event. No alert thresholds were changed.
- Several original Investigator scoring patterns could match the question
  itself. Historical answers were not retained or rescored. All scenario
  declarations now have a regression check that rejects the original
  prompt as a diagnosis.
- On the ad repeat the incident list timed out at 15:31:47. The firing
  was timestamped 15:31, with incident events observed at 15:33:57 and
  folded state at 15:35. At 15:37 the Overview issue, exact incident
  row, drill-in summary and ad membership were present. The runner now
  retries a missing list row once after verifying all three durable
  signals. Drill-in follows that check. Earlier timeouts remain recorded.

### Browser validation caveat

Early private Investigator runs, including the CPU retest, timed out.
The test browser had served the local entry bundle at the installed
entry URL. A lazy import loaded that same bundle again at the local
URL. This replaced the chat while the original investigation continued
to run. An immediate synthetic response reproduced the detached editor
only with that override. Mapping the old URL to a re-export of the
candidate module kept one instance and retained the reply. Those
private timeouts with the duplicate bundle are invalid. The installed
results are unaffected.

### Incident isolation

After approval, the runner's recorded injection times were compared
with the remaining open or resolved incidents. Two new incidents
matched, ad at 15:31 and product catalog with checkout at 15:56.
203 of 205 failed checkout traces in the latter window contained the
injected catalog error. Both incidents had only grouping events, with
no operator changes. Each received a single verified closure event.
The next incident state read showed no remaining non-closed rows.

### Additional 3.2.0 exercises

All five disruptive cases were explicitly approved. The agent loop
was ineligible because no inbound agent requests were observed. No
agent, privacy or browser-only flag was changed.

- The first lock process terminated during its telemetry wait. Manual
  restoration was verified immediately. After cooldown, 3,000 database
  calls had zero slow matches. The next run verified contention but
  missed the p99 chip. Its prior window included the interrupted fault.
  Replaying the original comparison in a private browser after ingestion
  produced 13.96 s versus 7.75 s, with a visible +80% chip. An isolated
  repeat with both preflight p99 values near 7.9 ms passed live (1/1).
  The recovery probe found zero slow matches in 1,692 calls.
- The Valkey test passed all three checks, including the failed trace
  and 3D error rate. The recovery sample found no matching failures
  in 1,023 cache traces.
- The first consumer stop verified continued order publishing and zero
  consumption. The 15-minute service rate dropped from 44.53 to 34.87
  per minute. The prior window included the Valkey outage. The 21.7%
  drop did not meet the existing 25% chip threshold. A private browser
  replay confirmed the original miss. Consumer group lag reached 158
  and returned to 0–1. The seven-minute recovery window included
  161 publications and 320 consumer spans. A repeat with separate
  comparison windows passed live (1/1). Lag reached 310 and returned
  to zero with 308 publications and 616 consumer spans after recovery.
- The first cart cardinality exercise raised the active latency series
  from one to 1,214, which remained stable after recovery. No overflow
  series appeared. A second bounded attempt produced 2,001 unlabeled
  series and one with `otel_metric_overflow=true`. The instant count
  proved exposure but the grouped histogram missed the numeric row in
  the first UI check (0/1). Reopening Metrics after cooldown showed
  both series groups and a 4.75 ms p95 for the overflow group. The
  runner now checks the same service, metric and dimension once more
  after cooldown when exposure is verified and the initial row is
  missing. A failed navigation remains failed.
- Flag restoration does not clear cumulative time series. The overflow
  group remained visible with the flag off. The final preflight
  correctly declined another activation. The [SDK specification](https://opentelemetry.io/docs/specs/otel/metrics/sdk/#cardinality-limits)
  describes overflow and the cumulative export behavior. No processes
  were restarted or metrics deleted to clear it.

## Release checks

The run accounted for 21 declarations. Sixteen had live exercise results.
Five were unscored or invalid because a prerequisite or the expected
effect was absent. The results do not constitute a green full suite.
The email and recommendation exercises highlighted latency changes
without a sustained alert. Neither establishes a missed qualifying
incident. The catalog diagnosis needs further investigation.

The candidate passed `npm run verify` (648 unit tests), separate strict
type checking of the harness, 50 local Chromium tests, package inspection
and static security checks. All 12 read-only host checks also passed
in the single-instance candidate browser. The planned staging change
is APM 0.20.7 and one saved query, `criblapm__home_alerts`.
