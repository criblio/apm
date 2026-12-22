# Payment outage with two live monitors

December 22, 2026. [ADR 0003](../decisions/0003-application-monitoring.md)
and the [episode replay](2026-12-22-application-alert-replay.md) describe
the resource boundaries and acceptance checks.

## Setup and regression

The installed 0.23.5 primary used the existing five-minute backend writer.
A temporary second monitor ran the eight generated Search definitions
for service summary, operations, dependencies, prior window, evaluation,
grouping, state and incident export. The four lookups, synthetic OTel
source and event store had independent names. Both applications observed
a service named `payment`. The control contained 12 healthy inbound
requests a minute with 4 ms durations. Exact grouping verified 960 initial
span IDs. An approximate distinct count estimated 967. The control had
metrics exports disabled. Only the test browser saw the temporary
registration and settings. The shared registry was unchanged.

Creating the first dataset briefly moved the engine to provisioning.
Waiting for readiness allowed creation of the independent event store.
The first saved search failed with HTTP 500 even though its ID was
unused. Search also required a unique display name. 19 of the 20 titles
in this configuration matched existing titles. The failed request had
left no saved search. With the 0.23.6 naming fix, all eight scoped
definitions installed and then compared unchanged. All 35 primary
definitions remained present. Automated tests check full and split
plans across ten application identities and reread the installed plans.

## Timeline

Times are UTC. Alert times come from durable event timestamps. Job
completion times come from Search History. The attachment itself carries
the fire timestamp, so it cannot measure grouping delay.

| Time | Evidence |
|---|---|
| 04:55–04:56 | Both services healthy, with traffic in both current and reference windows. |
| 04:57:04 | Enabled the homelab payment failure at 50%. |
| 04:57:19 | First observed failed inbound Charge span, about 15 seconds after activation. |
| 05:00:27 | Primary entered pending with 74 actionable errors in 1,193 service spans. |
| 05:01 | Control stayed clear with 156 current and 180 prior requests. Both caches had the same logical event ID and different, correct results. |
| 05:05:27 | Primary fired on the second bad evaluation with 178 errors in 1,275 spans. |
| 05:06 | Control stayed clear. |
| 05:07:02 | Primary scheduled publication completed. |
| 05:07:56 | A unique marker appeared in the staging System Messages destination. |
| 05:08 | Two concurrent service detail tabs showed 408 and 128 requests. Only the primary had a firing badge. |
| 05:08:34 | Primary grouper completed. |
| 05:09:26 | Primary incident state completed. The live eval verified the exact alert, signal, system attachment and open membership. |
| 05:12:19 | Restored payment failure to off. A later check of 346 inbound Charge requests starting one minute after restoration found zero failures. |
| 05:20:17 | One primary lookup export failed. The next run succeeded at 05:25:05. |
| 05:27:42 | Changed the two temporary lookup schedules. Both lookup joins still returned the expected membership. |
| 05:30:28 | Primary entered resolving with zero errors in 940 current service spans. |
| 05:32:02 | The publication job for that bucket completed. |
| 05:35:27 | Second clear observation with zero errors in 984 service spans. |
| 05:40:27 | Third clear observation resolved the alert with zero errors in 972 service spans. |
| 05:42:02 | Scheduled publication completed for the resolution. |
| 05:44:09 | Primary incident state finished. The membership lookup then showed resolved for the primary and no membership for the control. |
| 05:45:18 | The early evaluator reported `outside-slot`. No primary decisions were stored for that cycle. |
| 05:47:02 | The publication job completed without the expected payment row. The control remained clear. |
| 05:50:27 | Primary resumed normally with zero errors in 984 spans. No manual write or restart. |
| 05:52:02 | Scheduled and durable results matched for all 17 primary services. The primary and control payment rows again shared the same ID and matched their respective stores. |
| 05:52:30–05:52:42 | The two service detail tabs showed 412 and 137 requests with no firing badge, denied calls or wrong-source queries. |

From injection, the first durable fire took 8 minutes 23 seconds. The
scheduled result took 9 minutes 58 seconds and receipt took about 10
minutes 52 seconds. From restoration, the resolution took 28 minutes
8 seconds. The 15-minute observation window retained failures through
05:25. The three clear observations then spanned ten minutes.

The internal notification used a temporary, separately bound Search
filtering to a new payment error-rate fire in the current bucket. The
pre-fault and pending runs produced zero results. The firing run produced
one result. The banner contained a test marker and no telemetry. Search
configuration alone cannot certify delivery. This exercise did not test
email or external webhooks.

## Missed evaluation

Search History alone would have passed the 05:45 publication. Both the
read-only authority check and the direct event check detected the gap.
Of 36 early invocations over three hours, 35 reported an export and one
reported `outside-slot` at the 18-second opening boundary. The ordinary
invocation one minute later correctly declined to write in early mode.

Waking a timer one millisecond before that boundary reproduced the same
skip locally. The Leader log does not establish the precise wall clock at
the check. In 0.23.6 an early wake within 25 ms gets one more short wait
before the original slot guard. No job is submitted until the guard
passes. A clock that stays early still submits zero jobs. A clock that
advances allows one measurement and one export. An unexpected refusal
now logs elapsed milliseconds and the abort flag. No other invocation
takes over an ambiguous write.

## What the two Investigators missed

Both installed 0.23.5 modes diagnosed degradation in the same 15-minute
interval starting at 04:57:04. Each made all eight planned reads and
rendered eight populated cards and a 58-span waterfall containing the
business operation. Server used two individual Search approvals. Matching
the original benchmark did not prove the window boundaries correct.

For inbound Charge requests, a separate span count exposed a shared error.
The emitter timestamps each one-minute count at the start of the minute.
The right-closed selector included the bucket beginning at 04:57 in the
preceding window. All 15 failures in that minute occurred after activation.

| Source | Prior failures / requests | Selected failures / requests |
|---|---:|---:|
| Both original metric plans | 15 / 518 | 293 / 608 |
| Raw spans at the requested seconds | 0 / 521 | 306 / 624 |
| Raw spans with both bounds rounded down to minutes | 0 / 520 | 305 / 622 |
| Corrected service metric plan | 0 / 518 | 305 / 622 |

The shared service plan now passes `offset 1m` to account for each bin by
its end time. Keep the original question, trace sample and time bounds.
For the benchmark, independently shift evaluation time with an unmodified
selector. Verify both aligned and four-seconds-past-minute cutoffs. The
remaining two-request reference gap is confined to 04:54, the last minute
before the 04:55 emission slot. A read-only replay of the emitter aggregation
from 04:20 to 05:20 found 11 requests in that minute against nine recorded
in metrics. All other 59 minutes matched. Late data is possible. The cause
is unconfirmed. Use raw spans when exact boundaries matter.

All eight corrected GETs returned data. Both local decoders agreed on
the operation totals from those responses. This replay used no more
model calls. Previous six- and eight-read reports retain their original
selectors on reopen and when filling gaps. No metric emitter, dashboard
or primary alert definition changed.

## Lookup contention

At 05:20 the two incident exports began 47 ms apart. The primary's
`func:store` error reported a missing file for the control lookup. Search
was updating different files concurrently. This observation implicates
concurrent publication but does not establish a platform root cause. The
next primary export succeeded. The primary lookup contained the open
payment membership. The control had none.

We moved the temporary reference to the preceding minute with compensating
time bounds and incident export to the following minute. See
[ADR 0003](../decisions/0003-application-monitoring.md#lookup-timing).
The scheduler immediately caught up the earlier incident slot. The
05:26 export began at 05:28:01. Treat catch-up separately from normal
start delays. The first staggered reference finished at 05:29:06 and
the incident export at 05:31:02. The primary finished its corresponding
writes at 05:30:06 and 05:30:17.

Enumerating every UTC minute in the generated fresh plans gives the
following model before scheduler jitter. Daily starts are unchanged.
These figures exclude dashboard reads and backend invocations.

| Applications | Searches | Daily starts | Typical five-minute boundary | Peak minute, previous → current |
|---:|---:|---:|---:|---:|
| 1 | 30 | 6,486 | 17 | 19 → 19 |
| 2 | 56 | 11,820 | 28 | 34 → 32 |
| 10 | 264 | 54,492 | 116 | 154 → 136 |

These are modeled starts. The live control had a smaller schedule. The
trial did not establish ten-application capacity or separation among
multiple secondary writers.

## First acceptance result

**The strict episode check failed continuity.** The complete 04:55–05:55
UTC replay requires 12 five-minute decisions in each event store. The
primary had 11 and matched 11. The control had 12 and matched 12. The
primary produced one error-rate fire, one linked attachment and one
resolution. The control produced zero of each. The only missing decision
was after the primary resolution. Keep the original result even though
the next observation was healthy. The [repeat on 0.23.6](#repeat-on-installed-0236)
below tests continuity across a new outage.

Search History gave a different measure of reliability. For the same
eight scheduled roles on each side, 95 of 96 primary jobs and all 98
control jobs completed. The control count includes a catch-up and an
additional reference slot after the timing change. All 21 observed
reference and incident lookup jobs due from 05:29 through 05:54 completed.
Among completed jobs, median / p95 delay from nominal slot to start was
9.9 / 55.1 seconds on the primary and 37.7 / 60.3 on the control,
excluding the 121.8-second catch-up. These delays include configured
jitter. They cannot isolate time spent waiting for a worker.

## Cleanup and candidate verification

Stopped fault injection and the synthetic generator. Rechecked all 1,644
control spans, 12 control decisions, exact saved definitions, binding
inventory, lookup descriptions, row counts and dataset metadata before
removal. Verified absence of all eight temporary monitor searches,
the separate test notification search and binding, four lookup files
and both temporary datasets. The engine returned to ready. The shared
System Messages destination and its one receipt remain intact. No
incidents were manually closed and no primary history was erased.

The 0.23.6 dry run found 35 unchanged primary definitions and current
acceleration. Policy files are unchanged. Local verification covered
964 unit tests, type checks, static security checks, 49 packaged files
and six backend endpoints. All 144 Chromium cases passed. One setup
reload failed during a concurrent rebuild, then passed ten consecutive
repeats and the complete suite with the build held fixed. The final
backend timer change has separate execution tests.

## Repeat on installed 0.23.6

On December 22 we repeated the exercise after confirming that the two
temporary datasets were empty. Search retained rows from the earlier
test. We checked the new schedule times, job IDs and exact cache-to-store
matches before enabling the fault. The first partial control evaluation at
06:26 UTC had no reference traffic. The one-hour replay starts at 06:30,
the first full cycle with both windows populated, before activation.
The test used the same eight control schedules and no notification
binding. The delivery result above belongs to the first run.

| UTC | Observed result |
|---|---|
| 06:30–06:32 | Healthy baseline. The primary recorded 1,100 current and 898 reference requests. The control recorded 156 and 180. |
| 06:32:36 | Enabled 50% payment failures. The first failed inbound Charge span followed 4.5 seconds later. |
| 06:35:26 | Primary pending with 32 errors in 1,123 service spans. |
| 06:40:27 | Primary firing with 128 errors in 1,121 spans, 7 minutes 51 seconds after activation. Control clear with 156 spans. |
| 06:42:02 | Primary publication completed. Both caches matched their respective stores under the same logical event ID. |
| 06:42:34–06:42:45 | Two open service tabs showed 479 and 136 requests. Only the primary displayed a firing badge. No wrong-source or denied reads. |
| 06:43:45 | Primary grouper completed. |
| 06:45:05–06:45:06 | The primary membership export finished just before the state fold. The current fold passed the exact fire, attachment and open membership checks. The lookup still carried an earlier fire time. |
| 06:47:52 | Restored the flag to off. During injection 238 of 470 inbound Charge requests failed. This operation count uses the exact injection interval. The service alert uses a rolling 15-minute window over service traffic. |
| 06:52 | The next export had caught up to the correct fire time. Only one attachment existed. The control still had no membership. |
| 07:05:27 | First clear observation, zero errors in 1,092 service spans. The alert entered resolving. |
| 07:10:27 | Second clear observation, zero errors in 1,096 spans. |
| 07:15:27 | Third clear observation resolved the alert, 27 minutes 35 seconds after restoration. Zero errors in 1,136 spans. |
| 07:17:02 | Resolution published. All 17 service snapshots matched durable history. |
| 07:20:27 | First stable cycle after resolution. The previous test missed this step. All 17 snapshots matched again. |
| 07:22 | Membership resolved only on the primary. The service tabs showed 460 and 134 requests with no firing badges, denied reads or wrong-source queries. |
| 07:25:26 | Second stable cycle. Both caches matched durable decisions and the control remained clear. |

**The 06:30–07:30 UTC replay passed.** For payment, each store recorded
and matched all 12 expected decisions. The primary had one error-rate
fire, one matching system attachment and one resolution. The control had
none. The backend logged 12 exports at the early slot. All 12 ordinary
invocations declined the slot as expected. Across 17 primary services
all 204 decisions had complete inputs and matched the replay. The
all-service totals include a latency fire on a different service at
06:50:26 and its resolution. Both fires had exactly one link. This checks consistency with the recorded inputs. It
cannot establish whether every signal warranted a page.

Search History showed 96 of 96 jobs completed on each side for the eight
roles in the test, including all 48 lookup publications. Median and p95
delays from nominal time to start were 12.0 and 57.0 seconds on the
primary and 34.0 and 60.3 seconds on the control, including jitter. The
06:45 overlap is a reminder that a successful export can still publish
the previous fold. Keep the timestamp check in future reliability tests.

After stopping the feed, we verified 1,668 synthetic spans and 13 healthy
control decisions including the partial warm-up. We removed and verified
the eight temporary schedules, four lookup files and both temporary
datasets. The payment flag was off and the engine ready. The original
System Messages receipt remains. No incident was manually closed.

For v0.24.0, all 35 primary definitions compared unchanged. Acceleration
was current and the app and agent grants matched v0.22.13. Local checks
passed for lint, 964 unit tests, TypeScript and package inspection. After
normalizing version strings and generated asset filenames, the 48 files
other than the updated README matched the installed 0.23.6 build.

This control used synthetic traffic, a browser-only registration and
no second metric export. Test operator provisioning, independent metric
exports, restricted roles and higher load against the
[full release gate](../../ROADMAP.md) before v0.30.0.
