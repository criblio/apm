# Guided setup and scheduled workload

December 19, 2026 · APM 0.22.1 candidate, based on [v0.22.0](https://github.com/criblio/apm/releases/tag/v0.22.0).

## Try the guide

1. On a fresh installation open **Configuration → Setup → Telemetry dataset**.
   On an existing installation use **Workspace → Dataset**. A draft can be
   checked before saving it. APM sends no preview jobs until requested.
2. Choose **Check last 15 minutes** or **Check last hour**. Check the sample
   size, inbound requests, service count and age. APM prefers an application
   request to a health probe. Server and consumer spans count as requests.
   Other span kinds can still demonstrate trace structure.
3. Choose **Preview trace**. The waterfall uses a separate three-minute
   lookup around the observed span, limited to 100 rows. The preview
   projects service, operation, kind, identifiers, status and timing only.
   On the active source, open the service or follow the time-pinned trace
   link. Changing the draft discards the prior evidence.
4. Review daily starts, owner counts, grants and storage before saving.
   The provisioning diff is the final list of proposed changes. Avoid
   concurrent installers and review private searches before applying.
5. After two cycles, use **Check recent runs**. This reads a bounded page
   of scheduled job history on demand and checks current definitions,
   latest status, timing and freshness for seven critical searches and
   all enabled metric exporters. Private, truncated and ambiguous results
   remain unverified. Also confirm actual samples in Services and committed
   alert results. A completed job alone cannot establish delivery.

![Checking a synthetic trace in light mode](screenshots/2026-12-19-guided-setup/trace-light.png)
![Checking a synthetic trace in dark mode](screenshots/2026-12-19-guided-setup/trace-dark.png)

## Workload and upgrade boundaries

- With five-minute cadence and metric generation, new installs schedule
  **34 searches and 7,638 starts/day**. The [prior inventory](2026-12-18-search-load.md)
  schedules 35 and 7,926. Existing `criblapm__home_service_time_series`
  definitions stay managed for external readers. New plans omit this
  cache when absent. Services now reads only slow traces and errors in
  its batched cache request, down from five partitions. Charts still
  use metrics with a live fallback. Trace originators load on demand.
- Backend evaluation is separate. At five-minute cadence its usual
  measurement and commit add up to 576 jobs/day when enabled. The
  evaluation policy, writer, permissions and schedules are unchanged.
- Kept the messaging fallback, manual comparison projection and daily
  noise snapshot pending consumer checks. Preserve separate percentile
  exports until a combined export demonstrates complete series.
- The [Lake v2 change](2026-12-18-v2-peer-query.md) affects database and
  messaging reads. Edge calls now group each child timestamp into its
  minute before joining on trace and parent span. A five-minute comparison
  on staging without exports produced the same 106 rows and 9,035 calls
  for both versions, including minute, direction and outcome. CPU was
  unavailable for this pair. Compare total cost and export completeness
  across both workloads before claiming resource savings.

## Verification

- The staging source returned 100 usable spans, 36 inbound requests and
  four services in a bounded sample. The exact trace lookup returned
  39 spans including the chosen request. The local bundle in the host
  iframe also rendered a selectable waterfall.
- The pre-upgrade check verified 16 of 19 critical scheduled jobs. The
  remaining three needed the proposed metric definition changes. The
  provisioning dry run found only `criblapm__metric_edge_calls`,
  `criblapm__metric_messaging`, `criblapm__metric_msg_lat_p95` and
  `criblapm__sysarch_messaging_deps`. Acceleration was already current.
- The second application's Lake source was unavailable to the configured
  staging account (HTTP 404). The current run covers Lake with local
  fixtures. Repeat the installed Lake checks on that workspace before
  closing the compatibility item.
- The final bundle rendered an eight-span trace in the staging iframe.
  Local verification passed lint, 890 unit tests, TypeScript checks,
  106 browser tests, build, package inspection and static security checks.
  Both screenshots use synthetic data.
- Local package `build/apm-0.22.1.tgz`, SHA-256
  `ed89f95c1025d8aefb8b5bd8800db24cf380fa2e154b29ee5000b7cffad12756`.
  An independently built CI archive can have a different checksum.
