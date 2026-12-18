# Moving alert decisions to the backend

## What changes

The backend evaluates the same 15-minute span population, prior counters,
error reference and service and operation baselines used by the scheduled
evaluator. The measurement query returns every operation before the
healthy-operation filter. TypeScript chooses the signal, advances debounce
counters, pins the error reference, decides whether to emit an event and
assigns its stable ID. A stale reference holds an open service's counters.
An idle operation with an open alert can recover on a verified operation run.

The backend starts at the existing one-minute offset. It submits one
private measurement job and one batch job on a normal cycle. Search
transports the batch to the existing dataset. The original saved ID
becomes a read-only view at minute two, so cached UI data can arrive
roughly a minute later. Incident grouping still runs at minute three.
There is no separate alert state in KV. The storage choice is open.

## Operating boundaries

- Use a five or ten minute cadence. Legacy one and two minute installations
  retain the scheduled Search evaluator. The durable evaluation key has
  five-minute precision.
- The native owner, installation ID, definition, schedule and both
  upstream definitions must match. The schedule body provides no authority.
  The backend checks the view again before exporting. A marker in shared
  KV or an old private result cannot activate a writer.
- A page has room for 998 observations and two upstream markers.
  Oversized, incomplete, ambiguous or stale input stops the batch.
  A batch over 256,000 JSON characters also stops. Investigate gaps in
  `app-backend.log` and Search History before proceeding.
- There is one scheduled producer. A local guard rejects concurrent calls
  in one worker. Existing observations and a final anti-join suppress
  visible retries. Search does not provide a transaction covering these
  reads and the append. Two independent workers starting before either
  write is visible could still duplicate an ID. Do not trigger a second
  evaluation manually. Never retry an uncertain submission automatically.
- After transfer, the manual TypeScript comparison is a consistency
  check. Its alert decisions use the same code as the writer. Use
  `eval/replay.ts --preview` as an independent check of the legacy KQL.

## Operator checklist

1. Review the [permission change](../development.md#transfer-alert-evaluation).
   Keep the original writer during deployment. Confirm the installed
   version and check that `npm run provision -- --dry` proposes no changes.
   The evaluator, service summary and operation searches must belong to
   this installation. Use the [ownership procedure](../development.md#move-a-private-schedule-to-apm)
   first for user-owned searches.
2. Run `npm run provision:alerts -- --preview criblapm__home_alerts`.
   This validates the measurement and output shape through the installed
   app without exporting. If the writer already ran, this simulation uses
   its latest counters. It cannot establish agreement with that earlier run.
3. With explicit approval to replace the saved definition, run
   `npm run provision:alerts -- --enable-backend criblapm__home_alerts`.
   The command repeats the preview. Run it after the current writer has
   finished, between minute 2:30 and the last 30 seconds of the cadence.
   Check ownership again. No saved searches are deleted or created.
4. From minute three of the next cycle, run
   `npm run provision:alerts -- --verify criblapm__home_alerts`.
   The check rejects empty, missing, stale, duplicate and inconsistent
   results. It compares the scheduled output with an independent dataset
   read. Check at least two cycles and a firing and recovery before
   accepting the transfer. Verify a single matching incident attachment.
5. If verification fails, stop further changes. Check for outstanding jobs,
   let them settle and confirm the approved rollback. Use
   `npm run provision:alerts -- --restore-search criblapm__home_alerts`
   in the same quiet interval. The restored writer disables the backend
   path. Verify its next scheduled and stored outputs. Restore Search
   before deploying any older build. Rollback cannot undo event writes.

## Validation before activation

Main staging returned 17 services and 42 operations. The export-free
transport preserved all fields on the 17 selected snapshots. A later
retry saw all 17 event IDs and the anti-join returned zero rows. The
read-only view matched all 17 original scheduled results after persistence.
One scheduled run took 58 seconds and an earlier read was empty.
The dry run found all 35 searches unchanged and acceleration current.
The local handler ran its complete preview over two private staging
jobs with exports blocked. It found no unknowns. An independent
88-row synthetic batch preserved quoted and Unicode service names,
fractional rates and all other snapshot fields across multiple literals.
Node 24 passed 804 unit tests, strict type checking, the bundle checks,
package inspection and static security checks. Chromium passed 98 tests
against simulated APIs, including the active backend mode in both themes.

## Main staging cutover

On December 18, 2026, [0.21.23 passed staging CI](https://github.com/criblio/apm/actions/runs/50351354738).
After a successful installed preview, the operator replaced only
`criblapm__home_alerts` at 17:47 UTC. The same ID, installation owner and
private visibility were preserved. The other 34 definitions matched their
pre-transfer fingerprints. The first two backend runs started at 17:51
and 17:56 and completed their writes in about 14 seconds each. Each
produced 17 unique service snapshots. Every field matched the expected
batch. The scheduled views and independent dataset reads also agreed.
The views took 2 and 59 seconds to finish, respectively.

The backend is the sole automatic alert writer on this installation.
Incident grouping and state still use scheduled Search. Older installations
keep the Search writer until an operator explicitly transfers it. A local
test of the packed handler exercised one firing, one resolution, six
suppressed retries and rollback during a running evaluation. We did not
switch the live installation back to Search.

## Payment fault

The harness enabled `paymentFailure` at 50% once, disabled Investigator
calls and left incident closure off. Times are UTC. Counts refer to the
15-minute window across all payment requests, including unaffected routes.

| Time | Observation |
|---|---|
| 17:55 | The harness verified activation. |
| 18:01 | The first affected evaluation recorded 104 errors in 1,181 requests and entered pending. |
| 18:06 | The second recorded 175 errors in 1,059 requests and fired once. |
| 18:09 | The fold showed payment in an open incident. Exactly one attachment referenced the firing event ID. The harness restored the flag and a separate read confirmed all flags were off. |
| 18:11–18:21 | The rolling window still included failed payments. No additional firing or attachment occurred. |
| 18:26 | The first healthy evaluation recorded 0 errors in 1,072 requests and entered resolving. |
| 18:31 | The next evaluation recorded 0 errors in 1,206 requests and advanced the recovery counter to two. |
| 18:36 | The third healthy evaluation recorded 0 errors in 1,036 requests and cleared the alert. |
| 18:39 | The scheduled incident fold resolved the incident automatically. |
| 18:40 | The lookup export completed. The payment entry matched the resolved incident ID, status and last firing time. |

The installed app passed all 15 checks across Overview, Services,
Errors, the service map, Alerts, incident detail and Search history.
From 17:45 to 18:40 UTC, replay matched 187 of 187 decisions across
the last Search cycle and ten backend cycles. All 11 intervals had
complete inputs. The episode had one firing, one matching attachment
and one resolution. No incident was manually closed. Each backend
batch matched its scheduled view with 17 unique events.
These were service decisions. No operation crossed its alert threshold.

The installed comparison and the operator replay matched on all 17
alerts, the attachment and seven incident states. The strict comparison
returned a partial report because one closed incident still lacked a
current health observation for a member. That historical gap predates
the transfer. Two export-free legacy KQL previews, one with failures
still in the window and one during recovery, matched the TypeScript
decision on all 17 services.

## Delayed view regression

The live view started 56.6 seconds after the firing timestamp. Adding
10 or 35 seconds to its start in a local replay made the 0.21.23
comparison report an unknown attachment. The comparison assumed the
search reading the event also wrote it. The alert and attachment were
already durable.

The 0.21.24 comparison checks the firing time, view run and stable
evaluation ID against the same five-minute UTC bucket. It still requires
one matching attachment after the event and rejects a prior bucket even
one second across the boundary. With network calls mocked, the packaged
handler matched the original firing and both delayed replays. The writer
uses the same bucket calculation as before. No grants, schedules, search
definitions or storage changed in the follow-up.

Node 24 passed all 806 tests, lint, project and strict backend type
checks, the production build, package inspection and static security
checks. The follow-up was tested locally using the cached firing
and synthetic transitions. The live fault ran on 0.21.23.
