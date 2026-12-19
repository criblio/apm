# Verify the installation and bound scheduled work

APM 0.22.2 builds on [guided setup](2026-12-19-guided-setup.md).
Use **Configuration → Setup** on a fresh installation. Already installed
operators can check their source under **Workspace → Dataset**.

## Walk through the evidence

1. **Try an example without connecting data** renders a synthetic
   reservation trace locally. It cannot satisfy readiness. For a real
   preview, check a source and select **Preview trace**. The elapsed time
   starts when this preview mounts for that source. APM sends no analytics.
2. On the active source, **Copy trace link** uses the host route and
   includes a trace ID and epoch second. The recipient needs access to
   this installation and its data. If the browser denies clipboard access,
   copy the displayed URL. Draft datasets have no share action.
3. Under **Review the workload**, open **Review access and workspace
   changes**. Check each proposed change and the visible owner and
   bindings. An unreadable notification inventory shows unknown. Visibility
   is limited by the caller. A configuration match cannot establish receipt.
4. Choose the optional groups before Apply. Each confirmation saves the
   shared setting separately. If the outcome is unclear, reload before
   provisioning. Any partial group stays in the plan for repair.
5. After two cycles select **Check recent runs**. It checks definitions
   and recent scheduled jobs, then independently checks a completed request
   export for drops, one PromQL request aggregate over two cadences, one
   bounded 30-minute event read for the exact alert bucket, and a complete
   incident membership snapshot. Missing or stale jobs block their own
   checks. The event read compares the published and stored keys and
   decision fields. A confirmed empty incident snapshot is valid.
   The fixed metric name is workspace-wide. A positive sample alone cannot
   attribute traffic to a dataset or verify every metric. Verify receipt
   directly at each notification destination.
6. A failed recheck retains prior evidence with its time in this view.
   Reloading reads the workspace again. Repeat **Check recent runs** to
   refresh data checks. Background navigation never launches verification jobs.

![Preview in the dark theme](screenshots/2026-12-19-setup-verification/trace-dark.png)

![A successful export, an unverified alert and an empty incident snapshot](screenshots/2026-12-19-setup-verification/data.png)

## Schedule choices

At five-minute cadence with metric emission enabled, a new installation
plans the following scheduled work. Browser searches, backfills and the
separate backend evaluator are additional.

| Groups skipped | Searches | Starts per day | Metric exporters |
| --- | ---: | ---: | ---: |
| Neither | 34 | 7,638 | 12 |
| Comparison | 33 | 7,350 | 12 |
| Messaging | 31 | 6,774 | 10 |
| Both | 30 | 6,486 | 10 |

Comparison supplies cached evidence for manual parity checks. Messaging
supplies topic edges and two derived metrics. Include each skipped group
and provision it before relying on those features. The browser and CLI
use the same filtered backfill plan. No schedule is deleted by these choices.
Main staging keeps all 35 existing searches including the old service
series cache. Its 7,926 scheduled starts/day are unchanged.

## Measure unattended work

`npm run --silent search:load -- --observe-minutes 1440` samples at
three-minute intervals and once more after a minute of grace. The command
accepts 1–1,440 minutes. Keep the process running in a matching checkout.
It reads two history pages per sample and serially reads statistics for
completed APM metric exports, retrying missing statistics while visible.
It creates no Search jobs. Each report is cumulative from the same start.
Use the final line and check missed samples, job counts, CPU coverage and
unknown exports. Compare successful plus failed and canceled runs with
planned starts per day for a full day. Incomplete retention or visibility,
in-flight jobs or a changed definition can explain gaps. The plan is fixed
at startup. Restart after changing schedules.

The report omits queries, job IDs, identities and telemetry. Standard job
start delays include API traffic. They approximate queue pressure and do
not isolate UI requests. Bytes are exported metric bytes. Source scan
bytes are unavailable from the sampled counters. The
[Search jobs virtual table](https://docs.cribl.io/search/vt_jobs/)
retained only 146 visible scheduled jobs in a 24-hour staging query.
Repeated samples are necessary to quantify sustained load.

## Aggregation trial

Staging, December 19, 02:15–02:20 UTC. Eleven sequential private jobs read
the same closed window with an overflow sentinel at 5,001 rows. All jobs
ended before export. Compare the production definitions up to the export
with three candidates. For each population summarize p50, p95 and p99
together by the original minute and service, including operation only in
the operation query. For edges reuse the trace and parent-span join and
summarize both outcome counts and p95 by minute, parent and child. Reject
invalid durations before comparing this prototype. None occurred here.

| Calculation | Matching values | Separate CPU seconds | Combined CPU seconds |
| --- | ---: | ---: | ---: |
| Service latency | 240 | 1.279 | 0.403 |
| Operation latency | 603 | 1.134 | 0.437 |
| Edge counts and latency | 197 | 2.879 | 1.267 |
| Total | 1,040 | 5.292 | 2.107 |

Every key and value matched with no duplicates in this window. The
[prior export trial](2026-07-23-vt-results-to-metrics.md)
lost rows. The [export contract](https://docs.cribl.io/search/export/)
requires scalar rows with matching types and labels. Keep the existing
writers until an isolated export and backfill trial proves those contracts,
including missing durations, retries and out-of-order parents. This single
read comparison cannot predict daily savings.

## Validation boundary

All 19 key jobs passed on staging. The staging host verified the three
data checks and rendered a time-pinned trace. Local tests cover both
themes, keyboard selection, denied history, stale results, missing data,
dropped exports, clipboard fallback and schedule persistence. An independent
third operator, a second live storage environment, a restricted role and
a destination receipt remain field tests.
