# Checking an outage across application boundaries

December 22, 2026. This follows the [direct dataset tests](2026-12-22-direct-application-validation.md)
and [ADR 0003](../decisions/0003-application-monitoring.md). These are
operator-side evaluation changes. All 49 packaged files matched the
untagged 0.23.5 staging candidate.

## Which incident belongs to the fault?

The live scenario runner used to accept any opening or attachment for the
right service after activation. A different signal could satisfy that
check. The [live checks](../../eval/incidentChecks.ts) now find the
expected producer, service and signal after activation, then join the
firing ID and timestamp to a system attachment. The latest incident state
must match that incident ID, service and fire time. This allows an existing
incident to accept a new fire without closing unrelated incidents.

Two monitors evaluating the same service in the same five-minute bucket
can deliberately generate identical alert event IDs. The event store is
part of the identity. [Episode replay](../../eval/monitorReplay.ts) reads
the two stores separately and checks each writer before reporting a
result. The grouper stamps attachments with the original fire time.
Subtracting these timestamps would incorrectly report zero grouping delay.

## Recorded exercise

The December 18 staging history from 17:55 to 18:45 UTC contained ten
complete five-minute evaluations for the affected service. All ten
matched a replay using their recorded inputs. This is a consistency
check against the current TypeScript decision logic.

| Evidence | Result |
|---|---|
| First pending decision | 18:01:11 UTC |
| Error-rate fire | 18:06:11 UTC, one matching system attachment |
| Recovery | 18:36:13 UTC, still healthy in the following cycle |
| Wider replay from 17:45 to 18:40 | 187 of 187 matching decisions, no skipped cycles |
| Wrong signal | Zero matching attachments for silence. The correct signal returned one. |
| Incident state join | A simulated state row based on the stored attachment matched only the correct signal. |
| Healthy service supplied as the affected one | All ten decisions matched and the episode check failed as intended. |

For a collision test, a second private read selected a healthy service
from the same installation over the same ten buckets. In memory only,
we assigned it the affected service name, matching logical IDs and a
separate test producer. Both sides matched all ten decisions. Moving the
attachment to the control failed both sides. Dropping one control cycle
also failed. This simulation does not establish independent scheduling.

## Publication and notification checks

Replaying the publication filter over ten buckets returned 170 decisions.
All ten had results, four had a firing payment status, and exactly one
had `event_type == "firing"` for payment. A results-count rule on the
full snapshot would match every cycle. Select only fresh transitions for
the intended application and verify receipt separately.

On December 22 the five normal cycles starting at 04:05 through 04:25 UTC
each had 17 unique decisions with event timestamps 27–28 seconds after
the bucket boundary. The two cycles with all three job completions visible
published at +122 seconds, grouped at +197 and +217 seconds and finished
incident state at +256 and +286 seconds. At 04:27 UTC the operator's
`provision:alerts -- --verify` check matched all 17 scheduled and stored
decisions. These offsets measure scheduling under normal traffic.

The installed Copilot and Server dry runs prepared the historical question
and window. Server also prepared its metric calls. The browser blocked
submission. Neither test created a session, submitted a Search or used
the model.

## Repeat on a live pair

Use the [operator steps](../../FAILURE-SCENARIOS.md#verify-an-error-rate-episode).
The [live exercise](2026-12-22-live-application-isolation.md) added a
temporary independent monitor with matching service names because the
two sampled direct sources had none in common. For a repeat, confirm
both monitors have traffic in the current and reference windows.

1. Record the target, application IDs, two source bindings, enabled
   schedules, approval scope and healthy baseline. Observe the same
   service across simultaneous tabs.
2. Time activation, the first affected span, the first durable fire,
   observation of the attachment and state change, receipt at the
   approved destination and recovery independently. Record polling
   intervals and scheduler delays. Count receipts at the destination.
   A search returning a row cannot establish delivery.
3. Restore only the exercised flag. Confirm a stable clear cycle and run
   the paired replay. Verify incident state separately because the
   incident can stay open after alert resolution. Compare both
   Investigators on the affected application and the same time range.

No live fault, notification, resource replacement, cleanup or model call
was part of this historical check. Keep the live gate open.
