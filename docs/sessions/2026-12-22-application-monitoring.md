# Application monitoring · Phase 2

Follow [ADR 0003](../decisions/0003-application-monitoring.md). The
[management changes](2026-12-21-application-foundation.md) precede this
work. Keep the final release gated by the [roadmap](../../ROADMAP.md).

## Verification plan

Use two direct datasets with the same service name. Exercise opt-in,
cancellation, reload, concurrent reads, a fault and recovery. Compare
saved IDs, caches, lookup seeds, event destinations and metric queries.
Check deep links and both investigation modes for cross-application
evidence. Retain the primary writer. Measure the plan for one, two and
ten applications. Keep synthetic jobs and history out of the shared workspace.

## 0.23.2 · Direct datasets

The primary application keeps its URL, Search IDs, writer and configuration.
The operator can reserve a second direct dataset in Manage applications.
Open the reservation to reach guided setup. Storage and search creation
have separate reviews. The setup wizard locks the selected dataset. Use
Configuration to start over after reviewing exactly which searches will be
deleted. Existing notification bindings stop this operation.

The old application ID, lookups, caches, settings and history are never
used for its replacement. The reviewed searches are deleted. Historical
events remain in Search under the previous dataset's retention policy.
No source dataset is deleted. If a step fails after a mutation, inspect
the remaining resources before any retry. KV has no atomic compare and
swap. Keep provisioning and registry edits serialized in the pilot.

## Default plan model

| Applications | Enabled searches | Scheduled starts per UTC day |
| ---: | ---: | ---: |
| 1 | 30 | 6,486 |
| 2 | 56 | 11,820 |
| 10 | 264 | 54,492 |

The tests generate and validate each fresh plan and enumerate its actual
cron expressions. A second dataset adds 26 searches and 5,334 starts,
17.8% fewer starts than duplicating the fresh primary. The difference
comes from three optional messaging searches and the backend comparison
input. Existing installations preserve their schedules. Neither dashboard
queries, manual exports, historic migrations nor backend jobs are included
in these projections. Several starts can coincide. Measure peak concurrency,
bytes scanned, cost and detection latency before using the modeled maximum.

## Verification and boundaries

- Synthetic tests use the same service name in two applications and feed
  the TypeScript decision model into the real application cache readers.
  They exercise steady background errors, one fire, one incident, reopening
  the reader mid-incident and recovery. They do not execute KQL on a Leader.
- Browser fixtures exercise separate confirmation, reload, keyboard navigation,
  scheduled ID and lookup isolation, canceled and blocked resets, review of
  26 deletions, replacement under a new identity and rejection of old links.
- Metrics series for additional datasets must have their own suffix.
  Unmapped workspace-native series remain available only to the primary.
  Copilot uses scoped service selectors. The ARE conversation includes the
  registration ID and rejects mismatches before rendering evidence or
  approving Search. ARE lists session timestamps across this member's
  sessions. Its API does not supply application labels in the list.
- Staging dry run found 35 existing searches unchanged and acceleration
  current. No new API permissions or scheduled backend invocations.
  Only the original installation can use backend alert authority.
- Still required before closing phase 2: live scheduled fire, incident
  attachment and recovery with a second independent source, end-to-end
  notification delivery, client and server agent evaluation, resource
  limits and measured 1, 2 and 10 application latency. Do not use a real
  customer source for load or failure injection without authorization.

The local validation passed 938 unit tests, 140 browser tests, the static
security check and inspection of the 49-file package. The screenshots
show simulated resources using both Cribl layout theme messages.

![Review a second dataset](screenshots/2026-12-22-application-monitoring/monitor-light.png)
![Dark setup](screenshots/2026-12-22-application-monitoring/monitor-dark.png)

## Host navigation · 0.23.3

The 0.23.2 CI smoke passed, but a separate check with a synthetic
registration in the installed shell reproduced a broken link. The iframe
started at the installation root. Cribl delivered the actual route in a
`popstate` after load. The original planner had already selected the primary.
The existing staging installation also omits the default source from KV.

On embedded root visits, allow the host to deliver its initial route before
mounting Overview. Allow 500 ms after load for a visit with no navigation.
A route that changes the application reloads the frame at the new path,
including when the host sends a later history navigation. This keeps the
document's settings and search IDs immutable. Honor the primary's original
default only after a successful settings read. The regression test sends
both directions of navigation after initial load and checks for zero jobs
and writes. Recheck the installed package using the same scenario.

The separate read-only staging baseline contained 62 completed runs of
31 out of 35 matching definitions, no failed or canceled runs, and a plan
of 6,774 scheduled starts per day. Median start delays from two samples
each were 2.0 seconds for alert publication, 47.6 seconds for grouping
and 50.3 seconds for the incident state fold. These include scheduler
jitter. This snapshot cannot establish end-to-end detection latency.
