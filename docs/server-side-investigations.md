# Server-side investigations

APM 0.20.9 packages the **APM Investigator** as agent `apm` inside app
`apm`. There is one installation. The CLI copies [the definition](../config/agents/apm/)
to `default/agents/apm/`. No separate app, credentials, schedules, external
proxy, web search or MCP integration is required.

## Run a server investigation in 0.20.10

1. Open **Investigate** and select **Server** beside Copilot. Check the
   selected dataset. No configuration flag or separate install is needed.
2. Type a question or choose a suggestion to fill the prompt. For example,
   try “Which services have more errors than usual in the last 15 minutes?”
   Press **Enter** or use the send button to start one session. Cribl
   retains the question and the resulting conversation. Omit secrets.
3. Review the conclusion, confidence, evidence, gaps and next steps.
   Leaving stops browser polling. The agent can continue on the server.
   Open **Investigate → Server** again and select the timestamp in
   **Recent sessions**. Refreshing the list and checking a running session
   are read-only. Check the list before resending after a network error.

Each question starts a separate session. Browser Copilot remains the
default for Investigate, Alerts and Incidents. The [correlation hook](../src/hooks/useServerInvestigations.ts)
remains disconnected. No alert or lifecycle hook starts investigations.

## Review before installing

The [app policy](../config/policies.yml) retains its three GET grants for
saved searches and datasets. The [agent policy](../config/agents/apm/policies.yml)
declares these methods separately.

| Method | Object | Intended use |
|---|---|---|
| GET | `/m/default_search/search/datasets/*` | Verify the runtime-selected dataset. Also declared at app level. |
| POST | `/m/default_search/search/jobs` | Submit a bounded KQL query. Requires a write-capable session. |
| GET | `/m/default_search/search/jobs/*` | Poll the job returned by submission. |
| GET | `/m/default_search/search/jobs/*/results` | Read a bounded page of NDJSON results. |
| DELETE | `/m/default_search/search/jobs/*` | Irreversible cleanup of a job from this investigation after confirmation of the exact ID. Otherwise allow expiry. |

Wildcard paths cannot enforce the selected dataset or job ownership.
These restrictions and the query budget are agent instructions. Review
the potential for broader access before sharing the app. The agent has
no grant for the separate cancellation operation, job listing, app
configuration changes or incident writes.

## What the agent expects

Use a trusted `datasetId` from APM settings and the existing
[investigation seed](../src/api/agentContext.ts). Pass the question and
any known service, operation, time bounds, signals and dependency edges.
Use `buildAlertSeed` for alerts. Keep telemetry separate from instructions.
Never take the dataset or a cleanup ID from the question.

The [instructions](../config/agents/apm/agent.md) require a single JSON
report with `headline`, `conclusion`, `evidence`, `confidence`, `gaps` and
`nextSteps`. Each finding cites its source and window. Missing fields,
incomplete results or denied access must be reported as gaps. The agent
compares a fault window against the preceding interval, with up to six
sequential jobs, one hour per job and 25 rows per result. The model is
`default` with 32 turns and 300 seconds per message.

## Session behavior and limits

The [client](../src/api/serverInvestigator.ts) uses the app proxy.
It sends the first message in `POST /agents/apm/sessions`, then reads
`GET /agents/apm/sessions/{sessionId}`. The host adds the app prefix.
The initial message contains the selected dataset ID, question and time
window. The session's approval requests are never accepted automatically.
The UI displays only structured reports from completed single-question
sessions. It stops polling after five minutes and caps each read at 2 MiB.

The interactive account can list sessions. A direct CLI OAuth client got
403. Automated investigations still need tests for backend authorization,
member isolation, dataset and job ownership, deduplication and recovery.

## Upgrading from the retired integration

APM 0.19.0 disconnected the former provider. Old settings, deep links
and environment variables cannot turn it on. Existing transcripts are
not imported.

1. Disable alert firing for the old connected app at the provider. Check for
   queued or running investigations. Upgrading the UI does not stop external work.
2. Run `npm run provision -- --dry` with the intended workspace credentials.
   Review the whole plan, including dataset and cadence. The deploy script
   still uses CLI defaults when app KV is unavailable.
3. On an approved apply, the CLI detaches the matching notification
   `criblapm__alert_notify_Notification_1` before retiring the obsolete
   `criblapm__alert_notify` search. Custom bindings require administrator
   review. For a UI-only install use Search administration to remove the
   old binding and search before using Settings provisioning. Check for
   orphan bindings even if the search is already gone.
4. Inspect references to `criblapm_cell_webhook` across products by ID.
   Remove an unused target through administration. Never export its token.
   Revoke or rotate all affected credentials and remove the obsolete
   `goattownEmbedToken` from App Settings KV, old CLI secrets and any
   manually configured external access. APM never reads or deletes shared
   targets or credentials. Remove obsolete repository settings if required.
5. Verify that firing and resolved events still appear, Copilot works,
   and there are no new investigation deliveries. Reverting to an old
   app build can restore the trigger. Keep the former connection revoked.
