# Server-side investigations

APM 0.20.9 packages the **APM Investigator** as agent `apm` inside app
`apm`. There is one installation. The CLI copies [the definition](../config/agents/apm/)
to `default/agents/apm/`. No separate app, credentials, schedules, external
proxy, web search or MCP integration is required.

## Run a server investigation in 0.20.11

1. Open **Configuration → Setup → Server-side investigations**. Use the
   switch and confirm **Enable server investigations**. This saves the
   installation-wide `areInvestigations` flag in `settings/app`. No
   re-provisioning is needed. The retired provider's setting is ignored.
2. Open **Investigate**. With this flag on, Server opens first. Switch to
   Copilot for a browser investigation at any time. An Investigate action
   from an alert prepares an editable draft in Server mode. Only sending
   the question starts a retained agent session. Keep secrets out of prompts.
3. Check the dataset, type a question and press **Enter**. Try “Which
   services have more errors than usual in the last 15 minutes?”
4. Review the exact query and time window. **Approve once** permits that
   Search job only. **Reject** declines it. The agent can request several
   Searches for comparison. APM never approves a deletion or changes the
   session's approval mode.
5. Look for the conclusion, confidence, evidence, gaps and next steps.
   Leaving stops browser polling. Work can continue until another approval
   is needed. Open **Recent sessions** on the left to return. On narrow
   screens, expand the picker above the report.

A question from 0.20.10 with a pending approval can be reopened by
timestamp. Try this before sending the question again. **Refresh** reads
the list and **Check again** reads one session. Neither repeats a decision
or starts work. The list provides times and states. The picker adds titles
as you open questions during this visit. Search filters these titles, dates
and states. **Load older** expands the visible list.

The flag defaults to off. Disabling it hides history and restores browser
Copilot for new visits. Existing sessions remain on the server. The
[correlation hook](../src/hooks/useServerInvestigations.ts) remains
disconnected. No alert or lifecycle hook starts an investigation.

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
| DELETE | `/m/default_search/search/jobs/*` | Agent grant for cleanup. APM cannot approve deletion. Let jobs expire. |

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
window. The client confirms the saved dataset and opt-in on send and
before approval. Each question creates one session.

When a tool is held, the session can be idle with a completed message.
APM pairs the held call with the pending approval ID and shows the Search
only when the full body, method, app path, dataset, relative bounds and
row limit are verifiable. Time bounds use seconds, minutes or hours, with
`now` allowed as the end. Other actions can only be rejected. The client
checks that the approval is unchanged before sending a single
`POST /agents/apm/sessions/{sessionId}/approvals/{approvalId}` with
`{"decision":"approve"}` or `{"decision":"reject"}`. The acknowledgement
reports the outcome in `items[0].status`. A confirmed decision advances
the inbox sequence within the same question. APM resumes reading until
another approval or a final structured report. Each wait lasts up to
five minutes and each read is capped at 2 MiB.

The session collection ignored offset and limit on the tested Leader.
APM sorts and pages the returned metadata locally. It never reads every
transcript to build the list.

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
