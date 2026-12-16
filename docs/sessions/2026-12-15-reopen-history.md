# Reopening server investigations

APM 0.20.18 expected a single new question to advance the inbox by exactly
one. It rejected a turn when a pending decision and a follow-up arrived
together. It also treated a repeated question on an interruption as new
input. These checks could block the entire history.

0.20.19 groups entries in transcript order, counts keyed follow-ups
separately and keeps the preceding tool result with its question. APM
still verifies the selected session, initial prompt when available,
dataset, unique follow-up keys and session-wide Search budget.

![Simulated interrupted session with follow-up](screenshots/2026-12-15-reopen-history/resumed.png)

If the saved message order cannot be verified, APM shows a read-only
history. A user can check again or start a separate investigation.
An unreadable continuation hides later content. A conflicting dataset
or session ID blocks replay.

![Simulated read-only history](screenshots/2026-12-15-reopen-history/readonly.png)

## Verification

The affected private transcript was unavailable. Regression tests use
synthetic turns that triggered the previous rejection. The browser tests
open each history twice through Recent sessions. They check the retained
evidence, questions, report and composer availability, and verify that
all requests to the simulated sessions are reads.
