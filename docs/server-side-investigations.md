# Server-side investigations

APM 0.20.9 packages the **APM Investigator** as agent `apm` inside app
`apm`. There is one installation. The CLI copies [the definition](../config/agents/apm/)
to `default/agents/apm/`. No separate app, credentials, schedules, external
proxy, web search or MCP integration is required.

## Application history

On 0.23.5, open a session in the application where it began. The list
shows timestamps for your sessions across applications. APM checks the
dataset and application before displaying the conversation. A start-over
retires the old links, even if you later return to the same dataset.
Older sessions with no recorded application ID work only on the original
primary dataset before its first reset. Start a new investigation if
APM cannot identify the earlier setup. No old transcript is deleted.

## Run a server investigation

1. Open **Configuration → Workspace → Server-side investigations**. Use the
   switch and confirm **Enable server investigations**. This saves the
   `areInvestigations` flag in `settings/app` for the primary or in
   `applications/<id>/settings` for an additional monitored application. No
   re-provisioning is needed. The retired provider's setting is ignored.
2. Click **Investigate** on a service, dependency, operation, trace,
   incident or alert to start one retained server session immediately.
   APM carries over the question, selected dataset, time range and known
   signals. An alert uses the timeline selection or its own episode.
   A trace includes a minute on each side. Incidents use the observed
   interval from opening through the last fire, or now if ongoing.
3. To ask your own question, open **Investigate** in the navigation,
   check the dataset, type a question and press **Enter**. Try “Which
   services have more errors than usual in the last 15 minutes?”
   Keep secrets out of prompts. Switch to Copilot for browser investigations.
4. Keep the session open. For service questions the agent first compares
   metrics across the selected window and an equal preceding interval.
   APM automatically approves up to six verified KQL jobs. Expand the Search count to inspect queries and windows
   approved during this visit. Requests outside the checks stop here.
   **Reject** tells the agent to continue without that action.
5. Inspect the charts, projected Search rows and request waterfall as results
   arrive. Request samples show local time with milliseconds. Hover a
   timestamp for UTC. Use **Full values** to see complete identifiers and
   operation names, and **View query** to inspect the KQL. An OTel span
   status of **Unset** means the instrumentation supplied no explicit verdict.
   Reopening the session replays recorded evidence. APM marks
   reports **Partial** when a submitted job lacks complete displayable
   results or a metrics call failed. Services also checks for four current trends,
   two current and two prior-window measurements and an application waterfall.
   A trace ID or monitoring scrape alone leaves the report **Partial**.
   Review gaps before acting.
   When available, **Load missing evidence** runs a separate check using
   your APM access and the original time bounds. It can read up to eight
   metrics and submit up to two scoped Search jobs. It samples the final
   15 minutes or the selected window if shorter, then follows one request.
   A failed metric response with a complete request path can be checked
   using only the missing metrics. A denied request or unfinished job
   blocks recovery. Results stay in this view. The agent's saved findings
   remain unchanged.
   Reopening a session never triggers this check.
   Leaving stops browser polling and approval. The server can continue
   until it needs another decision. Select the session in **Recent sessions**
   on the left to resume, including approval of eligible pending Searches.
   On narrow screens, expand the picker above the report.
6. In **Server**, type a follow-up and press **Enter** or click the
   **Send** arrow. APM checks whether you are continuing a diagnosis or
   starting a different investigation. Use **Choose scope** while drafting
   after a report to make that choice yourself.
   During an investigation, choose **Queue message** to let the agent
   finish, **Stop and send** to redirect it, or **Keep editing** to return
   to the draft. Escape also dismisses the choice. Until Cribl identifies
   the active answer you can queue a message or wait for **Stop and send**.
   **Queued in this session** means ARE acknowledged a queued message.
   Wait until it appears in the transcript before sending another.
   Resolve any pending action first.
   **Queue message** always stays in the current session and shares its
   Search budget. **Stop and send** checks the new request after ARE
   confirms that the original answer stopped.
   Start a new investigation to switch datasets.
7. When the session shows an unfinished answer, choose **Stop answer** to
   interrupt it. To redirect it, type the new guidance first and choose
   **Stop and send**. Review the current question and any replacement
   before confirming. **Keep working** dismisses a stop without a draft.
   Unfinished work may be lost. Previously submitted Search jobs may
   keep running. APM retains recorded evidence and labels the stopped
   answer. The control waits for a visible active question and is hidden
   during queued delivery and approval review. You can leave the session
   or choose **Stop waiting** while Cribl responds. APM also stops waiting
   after 15 seconds. This ends the local wait. The server may have already
   acted. Choose **Check session** before retrying.

### Changing direction

| What you ask for | What happens |
|---|---|
| Explain a finding, compare evidence or look at traces instead of logs | A follow-up uses the current session and its remaining budget. |
| Investigate a different named service | A fresh session starts with a new service review, metrics comparison when enabled and a representative trace plan. |
| Start a separate investigation on another topic | A new session receives the new question and telemetry guide. |
| Repeat this diagnosis from scratch | A new session rechecks the original subject with a fresh tool budget. |
| An unclear request or an unavailable intent check | APM keeps your draft. Choose **Continue here**, **Start fresh** or **Keep editing**. |

New investigations use the configured dataset and keep the selected time
range unless your new question supplies a recognized relative range.
APM leaves the previous history in **Recent sessions**. It does not carry
the earlier report, operation, known signals, incident or evidence into a
different investigation. Browser Back returns to the prior conversation.

The automatic check uses the existing Cribl Copilot client. It sends
the submitted text and current service name when available. It does not
send prior messages, results, the dataset ID or session identifiers from
the investigation. A check uses model quota and can take up to eight
seconds. APM only accepts a new service name copied from the submitted
text. Put names containing spaces in quotes, such as “Investigate
"billing worker" instead.” It builds the actual queries locally. Manual choices and the
explicit queue action skip this check.

### Checking history

**Refresh** reads the list. **Check again** resumes the selected session.
Neither starts another session. If a write loses its response, check the
existing session before submitting another question. The list provides
times and states. The picker adds titles as you open questions during
this visit. Search filters these titles, dates and states. **Load older**
expands the visible list.

### Open a saved investigation

Use **Copy link** to bookmark the selected server session. The link uses
the installed app path plus `/investigate/<sessionId>`. It contains no
question, dataset or evidence. Treat the link as internal. Cribl checks
the signed-in account's access when opening it. The list comes from that
account's APM agent session API. APM does not publish transcripts to app
KV or grant other members access when you copy a link.

Opening a link, using Back or reloading displays the saved history. Type
directly into the follow-up box to continue a verified conversation.
Finished answers need one transcript read. For unfinished answers with
activity in the last five minutes, APM checks after 2, 4, 8, 16 and 32
seconds. A new turn resets the delay. Missing timestamps get the same
bounded checks. If updates pause, **Check again** reads the current state.
Leaving the page stops these checks without stopping the agent.

Opening a URL alone never submits a question or decides a tool request.
If the agent is waiting for an eligible Search, **Enable scoped Searches**
lets it proceed under the usual limits. Selecting a session in **Recent
sessions** also enables eligible Searches. An unverifiable conversation
still opens as read-only history when possible.

For troubleshooting, **Copy diagnostics** copies a JSON timeline with
turn and inbox sequence numbers, completion and interruption flags,
pending approval count and event types. Repeated question numbers
identify repeated message envelopes. The timeline includes up to 64
recent turns and 32 events per turn. It omits question text, tool inputs,
results, account and session IDs. If clipboard access fails, select and
copy the text shown below the controls.

The flag defaults to off. Disabling it hides history and restores browser
Copilot for new visits. Existing sessions remain on the server. The
[correlation hook](../src/hooks/useServerInvestigations.ts) remains
disconnected. No alert or lifecycle hook starts an investigation.

## Review before installing

The [app policy](../config/policies.yml) includes four GET grants covering
saved searches, datasets and the query route. The [agent policy](../config/agents/apm/policies.yml)
declares these methods separately.

| Method | Object | Intended use |
|---|---|---|
| GET | `/m/default_search/search/datasets/*` | Verify the runtime-selected dataset. Also declared at app level. |
| GET | `/m/default_search/search/query` | Query the metrics store using PromQL. This route also permits general inline and saved queries. |
| POST | `/m/default_search/search/jobs` | Submit a bounded KQL query. Requires a write-capable session. |
| GET | `/m/default_search/search/jobs/*` | Poll the job returned by submission. |
| GET | `/m/default_search/search/jobs/*/results` | Read a bounded page of NDJSON results. |
| DELETE | `/m/default_search/search/jobs/*` | Agent grant for cleanup. APM cannot approve deletion. Let jobs expire. |

The [backend comparison](sessions/2026-12-17-backend-comparison.md)
uses the app-wide query grant to read a fixed scheduled result. The
[alert evaluator](development.md#transfer-alert-evaluation) can submit
private Search jobs through the app-wide job POST and read its own
results through the query route. Only the agent has a job DELETE grant. The agent
has a separate grant on the same route. Its instructions restrict requests to `searchJobSource=metrics`, APM series, the requested
and preceding intervals, and eight reads. The platform checks the HTTP method
and path. It cannot enforce the query parameters or the read count. Review
this access before enabling Server or granting members access to the app.

Wildcard paths cannot enforce the selected dataset or job ownership.
The agent receives these restrictions as instructions. APM also checks
each held job submission. Review the potential for broader access before
sharing the app. The agent has
no grant for the separate cancellation operation, job listing, app
configuration changes or incident writes.

## What the agent expects

Use a trusted `datasetId` from APM settings and the existing
[investigation seed](../src/api/agentContext.ts). Pass the question and
any known service, operation, time bounds, signals and dependency edges.
Use `buildAlertSeed` for alerts. Both clients use `buildTelemetryPreamble`
for record types, metrics, Cribl KQL and OpenTelemetry field mappings. A service
is identified by `resource.attributes['service.name']` on spans. The
span's `name` identifies the operation. Browser-only tools and rendering
instructions stay in Copilot. Keep telemetry separate from instructions.
Never take the dataset or a cleanup ID from the question.

The [instructions](../config/agents/apm/agent.md) require a single JSON
report with `headline`, `conclusion`, `evidence`, `confidence`, `gaps` and
`nextSteps`. Each finding cites its source and window. Missing fields,
incomplete results or denied access must be reported as gaps. The agent
uses the same service plan as Copilot. APM supplies complete method and
path arguments for the eight Server reads, including selectors and window
lengths. ARE still generates tool calls. The evaluation checks actual
attempts against the plan and counts omissions and retries. A missing
range can invalidate a chart even if the final diagnosis is correct.
For a service review with a valid metrics plan, Copilot uses the supplied
signals and skips the separate all-service comparison and recent deployment
lookup. Other questions retain the preliminary checks. Both modes keep
explicit time bounds when the question also contains relative wording.
Each group includes a visible range selector to check before a call.
Instant queries omit the step parameter and still need a range selector
inside both `sum_over_time` and `avg_over_time`.
Four operation and dependency trends show timing. Two instant reads
per window measure requests by operation and outcome and the mean of
the reported operation p95 gauges. Summing points on a chart can include
data outside the window. Starting in 0.23.6 the shared service plan uses
`offset 1m` to count each minute by its end. An investigation starting at
10:00 no longer attributes failures between 10:00 and 10:01 to the baseline.
Endpoints between minutes round down for these rollups. Use spans for exact
timestamps. Reopening a report or filling gaps keeps its original convention.
A pair of completed dependency reads with zero
samples leaves downstream health unknown. The cards show this limitation
without suggesting a retry. Missing responses, one-sided gaps, failed
requests and absent service measurements still mark the report partial.
Earlier six-read reports keep their original checks. APM's `metricsRead: false` setting tells it to skip metrics.
The agent can sample up to six sequential KQL jobs, one hour per job and
25 rows per result in general. The second job of a service review can
return up to 100 projected spans of a single sampled trace. APM verifies
the exact template, both IDs from a completed sample in that exchange
and a window of at most three minutes containing the sample time.
The sample is ranked first, then errors and the remaining spans by time.
A full page may omit other spans.
A single trace cannot establish the health of an entire service. The model is
`default` with 32 turns and 300 seconds per message.

## Session behavior and limits

The [client](../src/api/serverInvestigator.ts) uses the app proxy.
It sends the first message in `POST /agents/apm/sessions`, then reads
`GET /agents/apm/sessions/{sessionId}`. The host adds the app prefix.
The initial message contains the selected dataset ID, question and time
window. The client confirms the saved dataset and opt-in on send and
before approval. Messages continuing the same investigation go to
`POST /agents/apm/sessions/{sessionId}/messages` with a JSON
`message` string. The app checks the HTTP 202 acknowledgement and
`items[0].messageId`. A unique key in the message lets APM identify
the corresponding user entry in settled turns, even when the same
question is asked twice. The tool evidence and report remain grouped
under each question. APM checks the original dataset and counts held
calls across all questions in the session. It never retries a message
automatically. After an uncertain send use **Check session** before
resending.

When you reopen a conversation, APM reads the questions in transcript
order. An interrupted answer can retain its evidence. A queued follow-up
can arrive in the same turn as the preceding tool result. Matching the
saved message key keeps identical questions separate.

**Read-only history** means APM can display saved information but cannot
verify the sequence well enough to act. APM pauses automatic approvals
and hides the composer, stop and evidence-recovery controls. Choose
**Check session** to read the current state again or **New investigation**
to continue separately. A different session ID or a changed dataset
still blocks replay.

The session client sends `POST /agents/apm/sessions/{sessionId}/cancel`
with `{}` after confirmation. APM suspends its approval loop, checks the
current dataset and active question again, and posts once. The endpoint
targets the session, so avoid controlling the same investigation from two
tabs. APM requires the matching interrupted turn and a settled session before
sending replacement guidance. If the answer finishes first or the stop
cannot be confirmed, the draft stays in the composer. Use **Check session**
to read the latest state. This control never requests Search job cancellation.

When a tool is held, the session can be idle with a completed message.
APM leaves the session in ask mode. It pairs one pending approval ID
with the held call and verifies the complete body, method, app path,
read-only KQL pipeline, dataset, bounds and final row limit. Time bounds
use relative seconds, minutes or hours with `now` allowed as the end,
or Unix seconds for historical data. Each job covers at most an hour
and returns at most 25 rows except for the fixed sampled trace above.
Other actions can only be rejected. The client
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
