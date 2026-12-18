# Comparing Search and TypeScript decisions

**Deployment update.** [Staging results and operator replay](2026-12-17-parity-deployment.md)
cover the installed 0.21.2 and the 0.21.3 change to manual comparison.
The schedule discussed below was tested on 0.21.2 and denied access to
private results.

**Original 0.21.2 branch proposal.** This is a local, offline test of the first
migration step. No staging upgrade, PR, alert cutover, automatic repair or
agent dispatch is part of this branch. The installed 0.21.1 has one HTTP
endpoint and two lifecycle hooks. The candidate adds one HTTP endpoint.

## Which system makes the decision?

| Work | Current authority | What changes on the branch |
|---|---|---|
| Span filtering, error classification, samples, percentiles and fleet outage guard | Cribl Search | Unchanged. Keep high-volume processing close to the data. |
| Error baselines, latency, traffic, silence, debounce, recovery | `criblapm__home_alerts` | Keep the existing event IDs, rules, writes and cadence. Retain extra measurements and prior state. Replay each emitted row in TypeScript. |
| Direct membership, one-hop dependency, new incident | `criblapm__incident_grouper` | Compare the assignment for each observed new firing against earlier membership and topology. |
| Status, severity, overrides, quiet periods | `criblapm__incidents_state` and `criblapm__incidents_export` | Compare the latest folded membership using the replayed service states. Keep the incident history and lookup intact. |
| Investigation | Member-initiated ARE session | Count potential investigations once per confirmed open incident per replay. No session, approval, billing or linkage from this function. |
| Provisioning | Settings and CLI | Same plan and ownership rules. `lifecycleStatus` still previews drift. Missing definitions cannot authorize repairs. |

The browser continues to read the same saved results. An **8% steady
error rate** at 1,000 samples per window stays quiet. If it jumps to 15%
and stays there, the first bad observation goes pending, the second fires
and three good observations clear the episode. The original 8% baseline
stays pinned during the episode. A missing reference is insufficient
evidence to declare recovery. The [offline tests](../../src/api/__tests__/decisionComparison.test.ts)
exercise these cases and the existing background-noise controls.

## Data flow and cost

1. The existing evaluator keeps current and reference counts and p95,
   prior state, counters, carried reference and sensitivity mode on its
   normal output. This increases the size of the durable events. The
   [snapshot](../../src/api/__tests__/__snapshots__/queries.golden.test.ts.snap)
   shows the additive fields. It leaves thresholds and transitions intact.
2. One new [saved query](../../src/api/decisionInputs.ts),
   `criblapm__decision_inputs`, reads the last 30 minutes of
   `$vt_results` from the evaluator, grouper, incident fold and dependency
   graph. It projects the required columns and upstream job IDs. No raw
   telemetry scan, join, export or new alert writer. At five-minute
   intervals this adds 288 scheduled cache reads per day, bringing the
   default plan from 34 to 35 searches.
3. At minutes 02, 07, 12 and so on UTC,
   [compareDecisions](../../backend/compareDecisions.ts) checks the
   definition against the bundled plan, then requests the fixed scheduled
   result with `force=false`. Two GETs per normal invocation. POSTing to
   the endpoint manually uses the same code and ignores the request body.
4. The [replay](../../backend/compare.ts) uses upstream run times. It
   compares [TypeScript decisions](../../backend/decisions.ts) with the
   writer's outputs. The existing framework supplies debounce transitions.
   The error test and numerical thresholds are shared with APM.
   Only aggregate counts, differing field names and the evaluation time
   reach the endpoint response and backend logs. Nothing is saved to KV.

**Permission change.** The app requests GET on
`/m/default_search/search/query`. The grant applies across the entire
app and allows general queries that can create jobs. The comparison
checks the scheduled definition before reading it, but those two reads
are separate and the platform cannot constrain parameters. Review this
exposure before sharing. The agent policy is unchanged.

## How to interpret evidence

- `compared` means the observed rows were comparable. Check `different`
  in alerts, correlation and incidents, and the per-field mismatch counts.
  `partial` means some evidence was unavailable. Zero observed fires says
  nothing about assignment accuracy. Count an `evaluatedAt` only once.
- `empty`, `stale`, `conflict`, `invalid`, `truncated`, `unprovisioned`,
  `denied` and `unavailable` cannot prove health or agreement. The reader
  rejects more than 1,000 input rows, incomplete results and a cached job
  older than ten minutes. It limits upstream snapshot age to 15 minutes.
- The reader samples the newest observable run. A faster cadence can skip
  cycles and a slower cadence can repeat them. Search keeps two runs.
  A prior fold or edge snapshot can therefore be unavailable. Grouping
  uses the previous observable fold as an approximation of the lookup the
  writer saw. The status check uses the current member list, so a new
  member can expose a one-cycle lag in the existing fold.
- This is a one-step comparison of **emitted** rows. It cannot detect a
  service or healthy operation omitted by the producer, validate the
  upstream measurements, or prove independent state durability. No live
  KQL or backend-identity check was performed for this candidate.

## Before changing a writer

Validate the new permission with restricted members and the scheduled
identity. Check definition and header matching, cached result visibility,
lag, coverage, queue cost and event size. Compare steady traffic, faults,
recovery, retries and outages. Explain each difference and report the
unknown denominator. Establish a single authorized writer, durable
idempotent commits, restart recovery and rollback before retiring any
existing KQL. [Saved-search migration](../research/saved-search-migration.md)
and unattended ARE authorization remain separate decisions.

## Local verification

- Compared all 16 cadence, low-volume and metric emission combinations
  against v0.21.1. Removing the extra projection fields yields the same
  evaluator text. The only new ID is `criblapm__decision_inputs`. No
  lookup seeds or other definitions changed.
- `npm run verify` passed lint, 727 unit tests and TypeScript.
  The local Playwright suite passed all 88 tests against simulated APIs.
- `npm run package`, `npm run inspect:pack`, `npm run security:static`
  and `node scripts/check-backend.mjs` passed. The inspector counts four
  bundled handlers. The manifest exposes two HTTP endpoints and two hooks.
