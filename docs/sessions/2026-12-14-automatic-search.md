# Context and Search approval in APM 0.20.12

Server sessions received a short question without the browser's OpenTelemetry
field guide. Investigate clicks also opened drafts, and some source pages
lost the event window. A service could be mistaken for an operation or an
older alert investigated against current traffic.

## What changed

- Copilot and Server now use the same guide for record types, Cribl KQL,
  service names, operations, span kinds, trace correlation and field access.
  Browser rendering tools remain specific to Copilot. Server uses the
  agent's JSON report format and Search grants.
- With Server enabled, an Investigate click starts one session. The selected
  range takes precedence over wording such as “currently”. Alerts carry
  the selected or observed interval. Traces include one minute of padding
  on each side. Closing an incident does not give us its exact end time,
  so APM uses the observed fire interval.
- The open session approves individually verified Searches and shows the
  query and time range on demand. The client checks the held request
  again and confirms settings before it posts a decision. It leaves the
  platform in ask mode. APM cannot approve a deletion.

![Simulated session with a Search and its time range](screenshots/2026-12-14-automatic-search/report.png)

## Validation and limitations

Browser tests cover the keyboard path from Services, a resolved alert,
reload, history, unsupported requests and a lost decision response.
Unit tests compare the shared preamble and exercise a service inventory
followed by a comparison query. Package comparison and staging dry runs
showed unchanged grants, 34 unchanged searches and current acceleration.

Opening a pending session resumes approval. Leaving stops the client until
the session is reopened. The client remembers attempted decisions for
this app instance. Server contracts still need durable deduplication and
member isolation checks before unattended triggers can be enabled.
See the [operator guide](../server-side-investigations.md).
