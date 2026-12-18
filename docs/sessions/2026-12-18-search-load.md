# How much work does the APM installation schedule?

Reviewed December 18, 2026 on the main staging installation of 0.21.27.
All 35 definitions matched the plan. This review leaves the live searches,
metric series, grants and alert cadence intact.

**Start with the edge join and the six latency emitters.** Together they
accounted for 77.31 of 165.22 CPU seconds in the short five-minute workload
sample. Removing the least useful cache would save many job starts but
only 2.40 CPU seconds in that sample. Measure both outcomes separately.

## Repeat the measurement

Use a checkout matching the installed app, Node 24, `npm ci` and the normal
operator credentials. Run `npm run --silent search:load`. This reads
settings, the installed plan and a bounded page of scheduled job metadata.
It does not submit KQL, read results, provision resources or print queries,
job IDs, identities or telemetry. Resolve plan drift before comparing.
The report counts enabled UTC schedules using the patterns emitted by APM.
A new unsupported frequency fails the report.

- `startsPerDay` is a schedule calculation. A missed tick, cancellation,
  retry or daylight change in a local clock does not change the UTC plan.
- The newest 200 scheduled jobs are workspace-wide. Retention, permissions
  and truncation limit coverage. Only matching IDs and current query text
  count. Zero samples means unknown. Failed and canceled runs are separate.
  Do not sum successive reports because retained jobs overlap.
- `medianStartDelaySec` measures creation to start, including scheduling
  jitter and any queue delay. `medianRunSec` measures start to completion.
  `observedCpuSec` sums reported `cpuMetrics.totalCPUSeconds` only for
  matching completed jobs with valid CPU measurements. This is neither an
  invoice nor a measurement of Leader or lakehouse saturation.
- For longer comparisons use [Search Job Inspector](https://docs.cribl.io/search/search-details/)
  and [job history](https://docs.cribl.io/search/vt_jobs/). Retain queue
  time, bytes scanned, engine utilization, export drops and result age.
  Separate scheduled, interactive, backend and CI traffic. Compare with a
  second installation and similar traffic before setting defaults.

## What ran

At 23:27 UTC, 27 five-minute searches produced 82 retained completions with
scheduled times from 23:12 through 23:27 UTC. Three or four observations per
search are enough to pick experiments. They cannot establish sustained
capacity. Median creation-to-start delay was 33.00 seconds. Median elapsed
execution was 1.55 seconds. The demo had recently been running a fault.

| Five-minute work | Definitions | Planned starts per day | Sample CPU seconds |
|---|---:|---:|---:|
| Edge calls | 1 | 288 | 40.03 |
| Request and operation latency percentiles | 6 | 1,728 | 37.28 |
| Other metric emitters | 5 | 1,440 | 32.83 |
| Caches, baselines, alert and incident pipeline | 15 | 4,320 | 55.08 |
| **Total** | **27** | **7,776** | **165.22** |

Four hourly jobs, one six-hourly baseline, one half-hourly deployment job
and two daily jobs add 150 starts. Total scheduled starts are **7,926/day**.
Twenty-four definitions share the nominal five-minute boundary. They need
not start simultaneously. A normal five-minute [backend evaluation](../../backend/evaluateAlerts.ts)
adds one measurement and one commit query, up to 576 more starts per day
at that pace. These are outside the schedule sample. No browser needs to
be open for this work.

## Inventory and decisions

Names below omit `criblapm__`. The [plan](../../src/api/provisionedSearches.ts)
and the [installed authority](../../src/api/alertAuthority.ts) determine the
actual searches. A direct query and a scheduled result have distinct costs.

| Schedules | Count | Consumer and recommendation |
|---|---:|---|
| `home_service_summary`, `svc_operations` | 2 | Required by the [backend batch](../../backend/alertBatch.ts) even when Services uses metrics. Preserve freshness markers. |
| `home_alerts_prev`, `error_propagation`, `trace_originators`, `op_baselines` | 4 | Previous-window comparison, error attribution, root classification and operation reference. Keep until equivalent inputs pass replay. |
| `home_alerts`, `incident_grouper`, `incidents_state`, `incidents_export`, `sysarch_dependencies` | 5 | The alert ID is a read-only publication and authority marker in backend mode. Correlation still needs edges, incident state and the exported lookup. Keep all five. |
| `alert_history`, `home_slow_traces`, `home_error_spans` | 3 | Alerts, incident timeline, Services and Errors consume cached history and examples. Preserve the short path to an actionable trace. |
| `home_service_time_series` | 1 | [Services](../../src/routes/ServicesListPage.tsx) loads its chart separately. The batched cache still fetches and parses unused buckets. First retirement candidate after checking other consumers. |
| `sysarch_messaging_deps` | 1 | The old map and detail cache helpers have no active page callers. The [Investigator](../../src/api/agentContext.ts) still names it as a fallback. Test metrics-disabled and messaging cases before moving to demand. |
| `decision_inputs` | 1 | [Manual comparison](../../backend/compareDecisions.ts) and replay need it, the active writer does not. Offer a diagnostics profile after preserving the previous membership and testing ownership and reactivation. |
| `noise_budget` | 1 | [CI](../../tests/live-generated-events.spec.ts) executes the query directly. No in-repo runtime consumer of the scheduled snapshot was found. Check external readers. Removing this daily job only saves one start. No current-definition run was visible in the sample. |
| `metric_catalog`, `attr_catalog`, `attr_catalog_export` | 3 | Metric discovery and Investigator attributes. The latter two are split for a planner limitation. Check the export receives a fresh catalog under jitter. |
| `deploy_events`, `error_rate_history` | 2 | Change history and Investigator drift lookup. The Dec 17 daily drift job failed. Dec 18 completed at 212.92 CPU seconds. Test incremental daily summaries and an explicit stale marker. |
| `metric_requests`, `metric_status_class`, `metric_messaging`, `metric_msg_lat_p95`, `metric_edge_calls`, `metric_edge_lat_p95` | 6 | [Metric reads](../../src/api/metricNames.ts) power RED and dependency views. Investigate the parent-span join before dropping a feature. |
| `metric_req_lat_{p50,p95,p99}`, `metric_op_lat_{p50,p95,p99}` | 6 | Service and operation percentiles have different populations. Test one aggregation per population with three labelled values. Never average operation percentiles to estimate service latency. |

## Experiments in priority order

1. Benchmark [edge calls and edge p95](../../src/api/queries.ts) over identical
   trace windows. Measure join cardinality, scan bytes, starts and CPU.
   Try sharing the parent-child join if Search can preserve the two metric
   contracts. Keep calls, error outcomes, edge direction, minute bins and
   latency identical under retries, missing parents and cross-bin traces.
2. Test six percentile jobs against two in an isolated workspace. The
   potential reduction is 1,152 starts/day. Verify support for the export
   shape and compare values, labels, missing buckets, backfill coverage,
   dropped rows, cardinality and retries before estimating CPU savings.
3. Instrument cache hits and fallback reads. Check workspace dashboards,
   notifications and custom clients. Test removing the unused series read
   first, then pause its producer in an isolated trial. Compare both themes,
   metrics on and off, empty and denied data, Service Map, Services and
   Investigator. Test the messaging fallback and diagnostics separately.
   If all three five-minute candidates and the daily noise snapshot can
   leave the default plan, that is another 865 starts/day.
4. Compare at least 24 hours on each of two applications. Require unchanged
   scheduled decisions, no missed incident attachments, equivalent metric
   results and no regression in UI readiness, freshness or interactive queue
   time. Publish costs per million spans and per active service. Restore the
   prior plan on drift. Never drop a definition on upgrade solely because a
   repository search found no reader.
