# Alert history and query pressure

## What happened

On December 14, from 04:31 through 04:34 UTC, native Metrics recorded 21 queue timeouts. The error counter rose by the same amount and may count the same requests. The oldest queued request waited about 19 seconds. APM CI had finished at 04:23 UTC.

Search history showed five overlapping copies of the same 24-hour, single-service alert history query. Each ran for 240–275 seconds. The browser waits up to 48 seconds for job completion and attempts cancellation. The job records show that all five completed, but do not explain why cancellation failed to stop them. Service Detail scheduled this query every 30 seconds, even with a read pending. Overview also requested 24 hours on load. Alerts could fall back to a live read on every poll.

System Insights showed interactive searches using about six of eight Lakehouse cores during the spike. The alert evaluator waited 286 seconds for a slot. After the wave of interactive work finished, scheduled searches caught up. The next two evaluator waits were 28 and 14 seconds. Native Metrics timeouts stopped at 04:35. These observations implicate overlapping work, though other scheduled and interactive jobs also ran during the interval.

## Change in 0.20.5

- Overview, Service Detail and Alerts read the newest retained `criblapm__alert_history` run through `$vt_results` for windows up to seven days. Filter by window and service before limiting the display. The staging rollup had 774 rows when checked.
- Keep the 30-second status badge poll independent. Start the history refresh timer after a read settles, respect the configured search cadence and skip hidden tabs. A missing or failed rollup never starts a raw fallback. A failed refresh preserves visible rows for the same inputs.
- Warn for missing history, unknown freshness, age beyond two cadences or a full result set. Selecting 30 days runs one live query capped at the newest 500 events. A deliberate refresh can run it again.

## Verification and follow-up

Lint, TypeScript, 636 unit tests, 34 local browser tests, build, packaging, archive inspection and static security checks passed. The browser suite holds a read open across refresh and timer ticks and tests polling, stale results, missing history, denied reads and explicit wide searches. With simulated Search and Metrics in the Cribl host, the candidate displayed scoped transitions in light and dark themes without requesting raw history. The provisioning dry run found 34 unchanged saved searches and current acceleration.

The existing seven-day rollup is still expensive. It keeps the first 2,000 transitions in ascending order, so very busy installations can lack recent rows. Measure its cost and coverage separately, then evaluate staggering panel schedules and retaining the newest transitions. Verify cancellation behavior separately before sizing the engine for duplicate work.
