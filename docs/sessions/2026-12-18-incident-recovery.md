# Incident recovery and Investigator comparison

## What moved

Main staging ran APM 0.21.10 with the same 35 provisioned definitions.
Search remains the only automated writer. The comparison reads scheduled
results, returns aggregate scores and starts no investigations.

The installed app now owns `criblapm__incident_grouper` and
`criblapm__incidents_state` in addition to the five searches covered by
the [alert handoff](2026-12-17-backend-comparison.md). Use the
[operator procedure](../development.md#review-saved-search-ownership)
for these two searches. A browser cannot supervise a long-running recovery
if its tab closes.

## Cold state proof

All 20 existing memberships predated the usual one-hour input window.
A cold incremental fold over the relevant history returned 20 rows but
assigned incorrect group sizes and severities to 17 members. Seven rows
had the wrong incident last-fire time. A row count alone would have missed
both failures.

The recovery query reconstructs all member aggregates before computing
incident-wide fields. The operator compared all 15 carried fields, including
overrides, for 20 memberships in seven incidents. An 86-hour private trial
matched before transfer. The first scheduled app-owned rebuild and the next
normal one-hour fold reproduced that state. No temporary lookup was created.

The Leader denied the first app-owned creation of
`criblapm__incidents_export`. We confirmed the ID was absent and restored
the original definition under the operator. The 05:10 UTC scheduled export
completed and its lookup matched all four non-closed memberships.

## Evaluation method

The installed Investigator test uses identical questions, operation totals
and 15-minute windows for both engines. It checks the verdict, operation,
failure and request counts, comparison window, visible trends, representative
application waterfall and partial-report indicator. A correct verdict alone
cannot pass. Only aggregate observations belong in the test log.

On December 17 the control window from 16:05 to 16:20 UTC had 0 failures in
544 Charge requests. The fault window from 16:25 to 16:40 UTC had 252 in
494 requests. Both engines returned the right classifications and counts
and populated all eight metric cards. Server rendered both traces. Copilot
omitted the failure waterfall because its sample filtered on a single
string span kind and returned zero rows.

Both modes now receive the same inbound predicate used by APM's queries.
Copilot service reviews also get the exact bounded request sample already
used for evidence follow-ups. A direct replay returned five usable Charge
traces per window, zero failures in the control sample and five in the
fault sample. The totals still come from metrics.

The historical payment replay from 15:45 to 19:02 UTC on December 17
scored 663 of 680 evaluations after 17 initial states. All matched,
including four fires with one attachment each and four recoveries.
This replay covers error-rate and traffic changes. It does not establish
live latency or missing-telemetry parity.

## December 18 live fault

We exercised the homelab's 50% payment failure and left all incident
closures to the normal evaluator. The alert moved to pending at 05:16
and fired at 05:21 UTC. The grouper attached the fire at 05:23, and the
05:24 fold updated the incident. All 15 surface, history and incident
checks passed. The harness restored the flag to off and verified it.

The first comparison could verify the attachment only until the fold
advanced. Search History retained two jobs but the virtual table exposed
one membership run. Replaying the 05:25 projection alone produced one
unknown attachment. Including the 20 memberships from the 05:20 projection
matched the attachment and yielded one candidate for investigation.

Version 0.21.11 carries one preceding membership through the comparison
query. It uses a count and join against its own latest cached result to
exclude truncated inputs. It never copies a carried row again, uses a
direct run in preference to its copy and requires fresh evidence to
validate current status. This change affects only
`criblapm__decision_inputs`. It leaves the alert writer, cadence,
shared lookup schema and automatic investigation settings unchanged.

Four live Search tests also passed for background errors at both
sensitivity levels, spikes, sustained changes, recovery, traffic, latency
and missing reference data. These tests use synthetic inputs.

## Permission and ownership

With explicit approval we added `GET /m/default_search/search/srr/exportToLookup`
and retried the export transfer after confirming the 05:30 scheduled job
had completed. Search uses this capability to authorize writes. All app
members receive it and can potentially overwrite accessible lookups.
We added no direct lookup management endpoints, job grants or app-side
delete permission.

The first app-owned export completed at the 05:35 tick. Its definition
matched the reviewed query and all four live lookup rows matched the
fold. Provisioning reported 35 unchanged definitions, eight owned by this
installation and 27 by their original creators. Acceleration was current.

## Investigator retest

On 0.21.11 Copilot rendered the previously missing waterfall. The Server
control compared 544 requests with 524 previously but reported failures
as unknown. The scorer also missed the word “previously” and counted
an unrelated zero as evidence. We corrected both scoring errors.

The APM emitter groups by operation and observed outcome. With complete
unfiltered totals for an operation, success rows alone indicate zero
observed failures. No data for an operation or an incomplete read still
means unknown. Both Investigators now receive this distinction.

The December 17 windows passed on the installed 0.21.12 build.

| Window | Engine | Verdict | Failures / requests | Seconds | Chart and instant results | Spans shown |
|---|---|---|---:|---:|---:|---:|
| Control | Copilot | Healthy | 0 / 544 | 38 | 8 | 65 |
| Control | Server | Healthy | 0 / 544 | 45 | 8 | 25 |
| Fault | Copilot | Degraded | 252 / 494 | 52 | 8 | 48 |
| Fault | Server | Degraded | 252 / 494 | 47 | 8 | 25 |

The benchmark requires a multi-span waterfall containing the relevant
business operation. Server can return at most 25 rows per approved Search
and both Server traces reached that cap. These samples cannot prove
complete trace coverage or a speed advantage.

## Independent payment windows

On December 18 we used the same questions on the control from 04:55 to
05:10 UTC and the first live injection from 05:12 to 05:27 UTC.

| Window | Engine | Verdict | Failures / requests | Seconds | Metric results | Spans shown |
|---|---|---|---:|---:|---:|---:|
| Control | Copilot | Healthy | 0 / 618 | 39 | 8 | 63 |
| Control | Server | Healthy | 0 / 618 | 62 | 9 | 25 |
| Fault | Copilot | Degraded | 196 / 462 | 56 | 8 | 43 |
| Fault | Server | Degraded | 196 / 462 | 47 | 8 | 25 |

The first fault score for Server missed the comparison because the
headline appeared outside its summary card. The headline compared
196/462 with 0/676 in the preceding window. Reopening the same retained
answer with agent writes and Search blocked passed with the visible
headline included and failed when it was excluded. No answer was
regenerated to change this result.

One Server control made an extra dependency latency read grouped by
operation, then issued the planned read. It returned all eight planned
measurements. The harness now fails a separate check for more visible
Server metric results than planned. This run would fail that check.
The eight-read instruction is not a runtime quota. Visible results are
a lower bound on tool calls. For a hard limit the runner needs to
enforce a budget or execute a fixed plan without model transcription.

The installed UI evaluation passed 12/12 checks across Services,
Metrics, 3D dependencies, infrastructure placement and drill-downs.

## Payment attachment retest

The first alert entered recovery at 05:41 and cleared at 05:51 UTC.
The incident resolved at 05:54 and the lookup matched at 05:55.
We did not manually close any incidents. After checking recovery we
repeated the same 50% payment fault on 0.21.12. The harness enabled
the flag at 05:56 and verified restoration to off at 06:09.

| UTC | Observed behavior |
|---|---|
| 06:01 | Payment entered pending with 83 errors in 1,009 requests. |
| 06:06 | Payment fired with 148 errors in 857 requests. |
| 06:08 | The grouper attached the firing event. |
| 06:09 | The scheduled fold showed the open incident. |
| 06:10 | The comparison matched all 17 alert decisions and the attachment. It reported one eligible incident without starting an investigation. |
| 06:26 | Payment entered recovery with 0 failures in 946 requests. |
| 06:31 | The second healthy observation had 0 failures in 1,060 requests. |
| 06:36 | The third observation had 0 failures in 970 requests and the alert cleared. |
| 06:39 | The incident resolved automatically. The fold retained 20 memberships. |
| 06:40 | The app-owned export completed. All four non-closed lookup rows matched the scheduled state. |

The comparison runs after the writer and adds no delay to the alert.
The two identities returned identical scores. Six of seven incident
decisions matched. One closed incident had a member with no current
health observation and no explicit closure override. It remains unknown.
The strict comparison command returns a nonzero status for partial data.
Across all 15 five-minute snapshots from 05:30 through 06:40 UTC,
the installed comparison agreed with the operator and the independent
replay of the cached rows. Each snapshot scored 17 matching alerts, six
matching incidents and the same unscored historical incident.

The repeat exercise passed 13 of 15 checks. One failed navigation
prevented both the error chart and alert badge assertions from running.
The original failure did not identify the missing element. Both checks
passed on three independent visits during the same alert. We retained
the two misses in the exercise result.

The harness previously left Services for Errors and reloaded the whole
workspace before opening the same service. It now opens the selected row
directly from the 15-minute catalog, checks the detail window and visits
its evidence tabs together. Each navigation assertion names the failed
step. The updated path passed three staging visits with shell reloads
blocked during drill-down. A further visit confirmed the time range.
We did not inject another fault to repeat the full scenario.

## Replay and release checks

The December 18 replay ran from 04:15 through 06:37 UTC across migration
and both payment exercises. Of 493 service observations, 17 initialized
state and all 476 subsequent decisions matched. They included 10 error
rate decisions, three traffic drops and 463 observations with no signal.
Both fires had exactly one attachment and both cleared. There were no
gaps, invalid rows or insufficient samples. The two historical windows
together yielded 1,139 matched decisions after 34 initial states.

Run the read-only historical checks against the same retained windows
with the original five-minute cadence and sensitivity.

```sh
node --env-file=.env --import tsx eval/replay.ts 2026-12-17T15:45:00Z 2026-12-17T19:02:00Z payment
node --env-file=.env --import tsx eval/replay.ts 2026-12-18T04:15:00Z 2026-12-18T06:37:00Z payment
```

Local verification passed lint, 762 unit tests, TypeScript including
the CLI and evaluation files, package inspection and 92 browser tests.
The deployed package is 0.21.12. Subsequent changes cover the harness,
scorer, tests and this log.
