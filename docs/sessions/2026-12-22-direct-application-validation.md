# Direct dataset isolation · 0.23.5

December 22, 2026. Untagged continuation of the [monitoring pilot](2026-12-22-application-monitoring.md)
and [ADR 0003](../decisions/0003-application-monitoring.md). The shared
installation still has one monitored application. This run added no
monitors, fixtures, grants or agent sessions to the workspace.

## What changed

The primary Investigator used the same implicit identity after a reset.
Returning to a previous dataset could make an older investigation look
current. New questions and follow-ups after a reset include the same
generation ID the application registry already uses. APM verifies the
dataset and identity before rendering history. Before sending a question,
interrupting or approving Search, it rechecks the saved binding. An
unmarked historical session remains readable only on the original primary
and matching dataset. Sessions created on a reset primary before this
change cannot prove their generation. Start a new investigation there.

Both Investigators now check derived metric selectors against the current
generation. Copilot rejects shared saved results and unrelated lookups.
Server evidence replay also rejects those queries. An additional application
gets the exact service plan or a bounded telemetry query. The session
list still shows this member's timestamps across applications. These
checks keep evidence separate in APM. They do not change platform grants.

## Direct data checks

Four private, sequential reads per live source used the same five minutes
from 03:39 through 03:44 UTC. Select two direct sources with OTel spans.
Run `previewSpans`, then `serviceTimeSeries(60)` for the whole source.
Pick a sampled span whose service has inbound traffic. Bind its trace and
span IDs to `reviewTraceTemplate(source, true)` and compare the selected
service's `serviceTimeSeries(60, service)` buckets against the original
counts. Use a fixed window and rebind the query builders between sources.
Avoid the filtered service summary until each source has its own
originator lookup. Report only aggregate results.

| Source | Services with inbound traffic | Preview | All trends | Trace | Service trend |
| --- | ---: | ---: | ---: | ---: | ---: |
| Primary | 16 | 342 ms | 459 ms | 625 ms | 463 ms |
| Second | 1 | 327 ms | 265 ms | 269 ms | 262 ms |

Both previews returned 100 rows. Each waterfall contained the selected
span and service, with 12 spans and one span respectively. Counts and
errors matched across all five one-minute buckets for each selected
service. No service names overlapped. The primary service trend read
240.9 MB against 241.3 MB for all services. Narrowing the final service
filter saved little scan volume here. Each timing is a single Leader
execution, excluding queue time.

## Same service, different applications

- The Chromium fixture opens two monitored `checkout` detail pages at
  once. Both tabs can read either synthetic source. Responses depend on
  the actual requested metric and saved search. One tab shows 111 requests
  and stays clear. The other shows 222 requests and a firing badge. Both
  keep their own counts when reloaded after recovery.
- The live baseline test runs the production KQL baseline and debounce
  expressions on generated rows. Ten cycles include steady background
  errors, a brief spike, a sustained increase, an elevated rolling reference
  and recovery. Each replay produced exactly one fire and resolution.
  All controls stayed clear. The TypeScript comparison and local incident
  fold cover decisions separately from scheduled delivery.

## Capacity

| Fresh applications | Searches | Starts/day | Peak starts in one UTC minute | Synthetic decision replay |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 30 | 6,486 | 19 | 341 ms |
| 2 | 56 | 11,820 | 34 | 392 ms |
| 10 | 264 | 54,492 | 154 | 896 ms |

The first three cost columns enumerate the generated five-minute default
plans, including the hourly schedules that coincide at midnight, before
jitter. A typical five-minute boundary has 17, 30 or 134 scheduled starts.
Each timing is one private `print` job with 1, 2 or 10 rows, zero bytes
scanned from telemetry and one affected service. It only times expression
evaluation. It cannot predict concurrent scheduled load or detection delay.

The existing staging configuration plans 6,774 starts/day. At 03:43 UTC,
84 runs completed across 31 of 35 definitions with no observed failures
or cancellations. Median start delays were 1.7 seconds for alert publication
(three samples), 39.0 seconds for grouping (two) and 34.1 seconds for
incident state (three). Measure queue time, bytes and the complete path
from ingestion to notification before deciding how many monitors to run.

## Next validation

The [live pair](2026-12-22-live-application-isolation.md) records the first
exercise and revised estimates after separating two lookup schedules.
For the full operator walkthrough, use an isolated pair with overlapping service names and independent
monitoring. Time a real fault through fire, incident attachment,
notification and recovery. Verify both investigation modes against the
same incident. Measure peak queue delay at each size. Evaluate spreading
independent dashboard and metrics work across minutes while preserving
the alert and incident dependencies. Keep v0.30.0 reserved until those
checks and the remaining [release gates](../../ROADMAP.md) pass.
