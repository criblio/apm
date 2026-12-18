# An app-owned scheduled Search can export to the staging dataset

On 17 December 2026, a temporary Strict app in main staging created one
private saved search. The scheduled job exported one synthetic event. An
independent query found exactly one matching event after cleanup. APM
remained on 0.21.8 with all 35 saved definitions unchanged.

## What the test establishes

The [initial handoff](2026-12-17-search-handoff.md) failed at creation
because Search denied the evaluator's Lakehouse export. The Leader's
SearchRuntimeRestrictionsMaintainer policy lists a separate export
capability. The following combination worked for the isolated test.

| Method | Object under `/m/default_search/search` | Purpose |
| --- | --- | --- |
| POST | `/saved` | Create the fixed test search |
| GET | `/saved/apmexportfa3f7f75__canary` | Check for an occupied ID |
| GET | `/datasets/{configuredId}` and `/datasets/{configuredId}/*` | Access one dataset by its literal ID |
| GET | `/srr/exportToSearchEngine` | Allow Search to export to the engine |

The last entry is a capability checked by Search. No handler sent an
HTTP request to that path. Treat it as a write permission when reviewing
app sharing. APM's existing dataset grant covers every dataset. This test
used one named dataset. It did not evaluate APM's complete KQL, lookups,
private upstream results or permission boundaries for other users.

## Evidence and cleanup

- Verified both IDs were unused, checked notification bindings and
  fingerprinted all 35 APM definitions. A bounded read returned zero
  existing markers. The query without its export stage projected one
  synthetic row. No source telemetry fields were copied into the event.
- Installed `apmexportfa3f7f75` 0.1.0 in Strict mode. The handler got
  HTTP 200 creating `apmexportfa3f7f75__canary`. The definition, job
  owner and installation ID matched. The job was private.
- The scheduled time was 23:45:00 UTC. Execution began at 23:58:53 UTC
  and finished at 23:58:57 UTC. The private result held one matching
  marker. The exported event had the scheduled timestamp of 23:45:00.
- A check during cleanup initially saw no job. The final check before
  the planned replacement caught the completed job. We stopped before
  installing 0.1.1 or creating another search. A separate dataset query
  verified the event ID, producer, type, canary flag and record kind.
- Removed the test schedule and app. Confirmed both were absent by ID
  and inventory, no bindings remained and the APM fingerprint matched.
  A second dataset read still found exactly one synthetic event. It will
  expire under dataset retention. The operator's alert writer continued
  to run.

## Implications for later tests

The workspace had 20% [scheduled search jitter](https://docs.cribl.io/search/scheduled-searches/).
Set `schedule.jitterPercent` to zero on disposable one-time trials. Check
for execution and durable output across the entire window before retrying.
The scheduled timestamp can precede the actual start by many minutes.
In this run a `now()` cutoff ten minutes after the scheduled instant did
not prevent a later execution from writing. Never rely on this condition
or absence from a job list as proof that a retry is safe.

The next trial should check the real evaluator's output before moving
the comparison, with one Search writer and operator rollback available.
Keep automatic TypeScript decisions and agent dispatch off.
