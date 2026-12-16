# Repeated rows in an Investigator trace

## What the staging test showed

The [0.20.13 CI run](https://github.com/criblio/apm/actions/runs/49425847150)
passed 676 unit tests, 65 simulated UI tests and 9 live tests. All 46
packaged files matched the local build. The three app-wide grants,
34 saved searches and dataset acceleration stayed unchanged.

One retained Server investigation used exactly the six planned PromQL
queries. Four covered the selected six hours and two covered the previous
six. Two automatically approved KQL jobs sampled five inbound requests
from the last 15 minutes and retrieved one trace. The charts, waterfall
and summary replayed without submitting another job. The sample alone
cannot establish service health over the full interval. The report also
identified limits in the operation-level comparison and dependency data.

The trace returned 18 rows with 14 distinct span IDs. Four repeated rows
matched every projected span field. The original waterfall counted all
18. A synthetic regression test also showed that an error span returned
twice could count as two failures.

## Correction in 0.20.14

APM compares repeated IDs within each trace. Rows with the same timing,
service, parent, operation, kind, status, attributes and events count once.
The trace card and detail view report how many rows were omitted. Different
observations of the same ID remain visible. No ingestion, query, permission
or saved search changes are required. Historical model answers are preserved.

Local replay of the recorded Search results produced 14 rows in the
waterfall, one root, no missing parents and a notice for four omitted
duplicates. The replay used no new model session or telemetry queries.

## Browser checks

Both simulated examples include one root and two identical copies of a
failed child. Check for two visible spans, one error and a duplicate notice
both on first display and after reopening the investigation.

![Simulated trace in light mode](screenshots/2026-12-15-trace-duplicates/light.png)
![Simulated trace in dark mode](screenshots/2026-12-15-trace-duplicates/dark.png)

## The standard Services button

The first 0.20.13 validation explicitly requested metrics and a trace in
the question. A normal service question could finish after KQL samples
alone. A monitoring scrape could win the latency sort and a trace ID could
be the last thing shown.

In 0.20.14, Services passes a separate task alongside the original question.
Service Detail suggests an observed application operation, preferring
failures and then high latency. Probe traffic remains in the service totals.
The agent receives the full comparison windows and a two-job request and
trace plan. APM checks recorded results and marks missing coverage Partial.

**Load missing evidence** is an explicit local check using the original time
range. It rebuilds queries from the verified dataset and service instead of
executing stored query strings. It never changes the agent's report.
The simulated browser test starts at Services, opens Service Detail and
clicks Investigate. It checks a scrape-only response, the Partial state,
and recovery of the measurements and trace without another agent call.

![Simulated service investigation with incomplete evidence](screenshots/2026-12-15-trace-duplicates/partial-review.png)
