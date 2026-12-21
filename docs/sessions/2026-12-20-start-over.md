# Start over when the telemetry dataset changes

Configuration used to keep the old event destination when the telemetry
source changed. Reinstall recovery could also offer the previous source
after an operator had already selected a different one. Both paths could
leave the new source sharing state with an unrelated application.

Setup now asks for the source first. Keeping the installed source allows a
settings repair. Selecting another source opens a review of the permanent
changes. APM verifies storage, removes the reviewed searches and saves
the new dataset pair. The operator returns to the fresh search plan.

![Review for a simulated change of source](screenshots/2026-12-20-start-over/change-source.png)

## Verification

- Tested independent event history, lookup seeds, metric emitters,
  backfill queries and Investigator queries across successive setups.
- Chromium tests use synthetic API responses for resets. They cover a
  complete install, a reinstall, an already saved source with stale
  searches, settings alone and a partial set of searches. Each case
  continues through search creation. Cancellation, a notification,
  concurrent edits and denied deletion stop the operation.
- The staging dry run returned 35 unchanged searches and current
  acceleration. Three item reads matched their list entries.
  No live installation was reset.

## Operational limits

This is a sequence of changes. A failure can leave new storage or
partially removed schedules. Recheck Search and settings before retrying.
APM checks the visible inventory and probes missing writer IDs. Use an
administrator who can see and manage the existing private searches.
Old datasets and derived data remain in Search. Existing external queries
may need the new metric or lookup names. See the
[operator steps](../development.md#change-the-telemetry-dataset).
