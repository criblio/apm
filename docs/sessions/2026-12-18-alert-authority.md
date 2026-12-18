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

These checks used operator access. The installed backend's job grant,
live export, schedule timing and rollback still need validation before
this becomes the active writer.
