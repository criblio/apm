# Server Investigator evidence in 0.20.13

A service investigation arrived with the selected six-hour window. The
agent used its single hour of KQL coverage sampling and returned a report
without retrieving results. The referenced job actually completed 6.14
seconds after submission. The session belongs to its creator, so the exact
number of status reads and reason for the early exit are unknown.

## Why the modes diverged

Copilot's executor can query the metrics store, search spans and request a
waterfall. The installed server agent has dataset verification and KQL
job grants. APM previously showed only a final report and a list of approvals.
The Leader confirmed that the REST tool returns a status line followed by
the response body. The transcript associates each response with a call ID.

The Leader lists `GET /m/default_search/search/query` for metrics. A bounded
read using `searchJobSource=metrics` returned inline samples. This route
also supports general inline and saved queries. A GET grant on the route
cannot enforce metrics-only use. The approved grant applies only to the
embedded agent. Query parameters and the six-read budget are instructions
for the model. All three app-wide GET grants stay unchanged.

## Changes in this branch

- Both modes share the RED series and field guide. For a selected service
  APM prepares current request and latency trends, dependency calls and
  latency, and an equal preceding comparison window using the same PromQL
  builders as the panels. A proposed query is never measured evidence.
- Agent guidance calls for polling the same running job, selecting an
  inbound request, separating reconnects from request latency and reading
  the trace across services. The KQL time and row limits remain unchanged.
- Server mode uses the framework transcript, metrics chart, Search results
  and summary components and APM's trace waterfall. The UI matches tool
  responses to their calls and Search results to jobs in the same session.
  It only projects diagnostic columns. Reopening a report does not reissue
  evidence queries. A session with missing job results is marked Partial.

## Validation

The local suite covers both themes, replay, incomplete jobs, mismatched
IDs, service-specific queries and six-hour baselines. Replaying a previously
completed synthetic session yielded its one-row Search card with no new
model or Search request. These screenshots use simulated metrics and spans.
Live server metrics and the trace workflow still require validation.

![Light mode with simulated evidence](screenshots/2026-12-14-server-evidence/light.png)
![Dark mode with simulated evidence](screenshots/2026-12-14-server-evidence/dark.png)
