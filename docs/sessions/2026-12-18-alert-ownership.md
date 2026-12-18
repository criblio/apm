# Private alert evaluation in main staging

On 18 December 2026 UTC, APM 0.21.9 added two manual transfers for
installations provisioned through Settings or the CLI. The first moves
the scheduled alert evaluator. The second moves the read-only projection
used by the TypeScript comparison. Scheduled Search still writes the
alerts. There is no new timer or automatic investigation.

## Access and recovery

The [isolated trial](2026-12-17-scheduled-export.md) identified the missing
Search runtime capability. The package and preinstall checks require the
exact grant `GET /m/default_search/search/srr/exportToSearchEngine`.
It permits exports to accessible Search datasets. Because APM already
has wildcard dataset access, review app sharing as a write permission.
The existing collection POST permits creating other saved searches.
APM has no app-wide job or DELETE grant.

Follow the [operator steps](../development.md#move-a-private-schedule-to-apm).
The operator checks the original definition, owner, notification bindings,
lookups, completed schedule and upstream private output. The backend
checks the installation and bundled dependencies again before creation.
These checks cannot lock the scheduler. Keep concurrent deploys and
provisioning idle. A transfer can lose history and cached results.

If readback is uncertain, check for an existing definition and active jobs
before retrying. For a confirmed missing ID, restore only that definition
under the operator. If a new writer fails, stop the migration, wait for
the current run to settle, verify the owner and bindings again and get
explicit approval for removal and restoration. Never overlap writers.

## Staging checks

- Node 24 passed verification with 749 unit tests, package inspection,
  static security checks and 91 local Chromium tests. The upgrade preserved
  the installation ID. All 35 searches matched the plan and acceleration
  was current.
- At 00:41 the operator's final evaluator produced 17 unique events.
  Each stored event matched its scheduled result. After this job ended
  the operator transferred `criblapm__home_alerts`. APM verified native
  ownership of the same private ID and schedule.
- At 00:46 and 00:51 the app-owned writer produced 17 distinct health
  events per run. All had positive reference traffic. Each stored event
  matched the private result on ID, status, transition and request counts.
  Neither run fired. The new capability worked on the actual KQL.
- We left `criblapm__decision_inputs` with the operator for the 00:50
  run. Its owner also owned the incident grouper and state fold. It
  read all 17 event IDs from 00:46, 19 edges and 20 incident memberships.
  This verifies access for that identity. It does not establish access for
  a restricted user or a different installation.
- The app could not read the operator's private comparison. After the
  second durable writer check we moved the projection under the same
  ID. The 33 other definitions retained their checksums. The provisioning
  dry run showed 35 unchanged definitions and current acceleration.
  The CLI counted five owned by this installation and 30 by users.
  Ownership review in the installed UI confirmed all five with mutations
  blocked. All 12 read-only checks of Services, Metrics and the 3D map
  passed against the installed 0.21.9.

## Comparison results

The 00:55 app-owned projection included all 17 event IDs from 00:51 and
19 edges. The installed backend successfully read it. Operator and backend
reports agreed on the same evaluation time and 17 matching alert decisions
with no mismatches or unknowns. Run the [two-reader check](../development.md#move-a-private-schedule-to-apm)
to reproduce this after a fresh schedule.

Both reports were **partial** and the command exited 1 as intended. The
projection contained zero incident memberships even though the operator's
00:54 state fold had 20. The comparison cannot score incidents or confirm
attachment from this input. No incident schedules changed.

An independent replay of stored events from 00:30 to 00:55:15 found
85 records over five cycles. After 17 initial records, all 68 subsequent
decisions matched. There were no gaps, invalid rows, fires or resolutions.
These checks overlap. Do not add their counts together.

Keep the TypeScript comparison manual. This trial proves private alert
access for this installation on quiet cycles. It leaves new fires,
latency changes, recovery, cross-window incident attachment and restricted
member access unverified. Before moving any incident writer, establish how
to preserve its previous private state, including open memberships older
than its event lookback. Losing a fold's cache can lose active membership
even if the next scheduled job succeeds.
