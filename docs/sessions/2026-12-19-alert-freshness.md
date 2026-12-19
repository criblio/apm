# Shorten the wait for backend alerts

## Where the delay came from

In the 12 hours sampled before the 0.22.3 staging upgrade, the backend
committed 144 distinct five-minute evaluations. Each contained unique
event IDs. The median last event timestamp was 69.36 seconds after the
boundary (range 67.13–71.40). The public saved job starts at minute two,
with additional scheduler jitter. At 17:30 UTC the decision was timestamped
at +69.71 seconds and the view did not start until +164.08 seconds.

These times measure publication of an evaluation. An outage can start
anywhere in an observation window. Detection still requires two bad
evaluations. Recovery still requires three good evaluations.

## What 0.22.4 does

The backend includes the expected batch size on each event before
duplicate suppression. During the publication gap the existing Alerts,
Overview and service detail reads include one additional arm against the
configured APM event dataset. It reads only the active evaluation, skips
canaries and requires a complete set of unique alert IDs, valid event
identities, counts and states. A service badge filters after validation.
The normal page refresh submits one query. No new schedule or polling
loop runs. Alerts still polls every 30 seconds.

Prefer the current saved result once available. Use the previous cached
result for a partial early read. Reject a partial sized publication with
no complete replacement. A denied event read can retry the cache alone.
Legacy installations without a separate event dataset stay on the cache.
Before the first sized commit older results remain readable. The early
read window runs from second 60 to 210 at five minutes or 270 at ten
minutes, allowing 20% jitter and one refresh. Larger delays can still
affect freshness. Notification bindings and the incident pipeline keep
using the existing saved result.

At five-minute cadence a completed measurement with a preceding service
summary or operation run gets at most one new measurement after five
seconds if the write window allows it. Persistently stale inputs stop
the evaluation before any write. A stale operation must never serve as
two independent bad samples. A missing, malformed, denied or ambiguous
result cannot authorize another job. The writer rechecks authority and
the slot before export. Preview and ten-minute cadence retain the prior
age limit. Ten-minute jitter can legitimately exceed the whole write
window and needs separate validation.

## Check a deployment

1. Compare the dry run with the installed schedule, policies and dataset.
   No saved definition or grant should change.
2. Check a fresh cycle after second 70. Use `alertReadPlan` and
   `newestAlertRows` against the installed event dataset. Record when a
   full batch becomes readable and which source the reader selected.
3. After `criblapm__home_alerts` completes, compare its published IDs,
   statuses and counts to the same persisted batch. Check
   `npm run provision:alerts -- --verify criblapm__home_alerts`. Check
   that the next scheduled cycle is unique. Never submit a second
   evaluation to recover a missed tick.
4. On rollback earlier versions ignore the additional event field.
   The saved result remains the delivery path.
