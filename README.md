# Cribl APM

Cribl APM gives you an APM experience — service health, distributed
traces, dependency maps, and AI-driven root-cause investigation — over
OpenTelemetry data landing in Cribl Search. It runs as a sandboxed
[Cribl App Platform](AGENTS.md) app inside your Cribl Cloud workspace.

APM reads OpenTelemetry spans and logs through Search, including federated
access to Cribl Lake. New installations store [APM events](docs/development.md#apm-event-storage)
in a dedicated log dataset on the same lakehouse engine as Cribl Metrics.
App-scoped KV holds settings, including the two dataset names.

## Review access before sharing APM

**Share APM only with members trusted to read all Search datasets and
saved-search definitions, create saved searches, submit jobs and export events to
accessible Search datasets in this workspace.** APM requests GET on
`/m/default_search/search/datasets/*` because administrators select the
telemetry dataset at runtime. This setting directs queries but cannot
limit authorization. Members may gain access through APM to unrelated data
even when they lack direct access in Search.

APM also requests GET on the saved-search collection and its child paths,
including query text. These grants apply to the UI and every backend function.
The [backend decision comparison](docs/sessions/2026-12-17-backend-comparison.md)
adds app-wide GET on `/m/default_search/search/query`. It requests cached
results of one scheduled search. The endpoint remains manual because
private results can deny the app identity. To run the same checks as an
authorized operator, use `node --env-file=.env --import tsx eval/replay.ts --cached`.
Keep results private. A partial comparison exits nonzero. The grant itself allows general inline
and saved queries, including queries that create jobs. Review this access
even with Server investigations off. Both the comparison and lifecycle
preview report aggregate counts.

The [backend evaluator](docs/development.md#transfer-alert-evaluation)
adds app-wide POST on `/m/default_search/search/jobs`. Members can submit
arbitrary Search jobs through APM even before the switch. APM uses the
grant for private measurements and alert batches and reads those jobs
through the query route. It has no app-wide job deletion grant. An operator
transfers authority after preview. The switch preserves alert IDs, history,
incident processing and the selected dataset. Investigations stay manual.

The [ownership migration](docs/development.md#move-a-private-schedule-to-apm)
uses POST on `/m/default_search/search/saved` to recreate a reviewed
schedule under APM. The grant also permits creating unrelated searches.
Search checks `GET /m/default_search/search/srr/exportToSearchEngine`
when exporting alert events and `GET /m/default_search/search/srr/exportToLookup`
when exporting incident membership. These GET grants permit writes to
accessible Search datasets and overwrites of accessible lookups across
the app. They apply even if you never migrate. Only the
operator can remove the original using their own Search permissions.

The [embedded ADE Investigator](docs/server-side-investigations.md) has
separate grants to read datasets, query metrics, submit Search jobs, read
their results and delete jobs. The metrics GET route can also run general
inline and saved queries. Wildcard paths cannot restrict access to the
selected dataset or jobs the agent created. Review these grants before installing.

## Getting started

Use these steps as the workspace administrator. Verify one real trace
before inviting other responders.

### 1. Make OpenTelemetry data available to Cribl Search

**[Connect an OpenTelemetry agent or Collector](docs/connect-opentelemetry.md)**
or download the [Collector configuration](docs/otel-collector.yaml).
Send OTLP to an OpenTelemetry Source in Cribl Search and route the spans
to a Search dataset on a Lakehouse Engine for fast queries. The app
expects individual span records with OpenTelemetry IDs, timestamps, kind
and service identity. Related logs and native metrics are optional.

APM uses the engine's `metrics` dataset for native metrics and derived
time series. The Metrics page can also read rows with
`datatype == "generic_metrics"` from the telemetry dataset. New installations
need a ready lakehouse engine serving `metrics`.

No OTel data flowing yet? The companion repo
[`criblio/otel-demo-criblcloud`](https://github.com/criblio/otel-demo-criblcloud)
stands up the OpenTelemetry Demo and ships it into Cribl Cloud.

### 2. Install the pack

1. Download `apm-<version>.tgz` from the
   [Releases page](https://github.com/criblio/apm/releases).
2. Ask a workspace administrator to use **Apps → Add App → Import from File** for a new install or **Upgrade** for an existing app.
3. Open APM from **Apps**. Review the permissions above before granting **App user** access to trusted responders.

### 3. Point it at your data and provision

On a fresh installation, APM opens **Set up Cribl APM** in a separate guide.
Choose **Exit to Configuration** for workspace options and diagnostics.
Return with **Open setup guide** or **Resume setup**. APM checks what you
have already saved before offering the next step. Deep links still open their target.

**Already have an installation?** Pick your **Telemetry dataset** first.

- **Changing sources starts over for everyone.** Choose **Review changes**.
  Check the list of searches that will be permanently deleted. Confirm
  **Start over with** your selected dataset, then finish step 3 below.
  Alerting pauses until you recreate the searches. APM keeps the old datasets
  and starts fresh event history, baselines and derived metrics.
  [Reset details and permissions](docs/development.md#change-the-telemetry-dataset)
- **Keeping the same source after reinstalling?** If you see **Reconnect
  existing APM history**, verify **Installed searches and datasets**, then
  select **Review recovery** and **Confirm and reconnect**. Existing searches
  and history stay in place. [Recovery checks](docs/development.md#reconnect-existing-apm-history)

1. In **Telemetry**, use **Browse datasets** or enter the
   ID receiving your spans and logs. The suggested ID is `otel`.
   Choose **Check last 15 minutes** or **Check last hour** for sparse data.
   Review the sample and select **Preview trace** to see the request path
   before saving. Counts describe up to 100 spans. A missing session ID
   does not invalidate a span. If Search cannot list saved searches,
   **Retry setup check** checks Search and the app backend immediately.
   You can still sample traces while access is being resolved.
2. Choose **Continue to event storage**, then **Set up event storage**.
   Confirm both dataset names. APM creates
   `apm_events` on the engine serving `metrics` with 30 days of retention,
   verifies it and saves both settings together. If a previous attempt already
   created it, review the proposed reuse. Upgrading the app alone leaves
   history and writers in place.
3. Choose **Preview plan**. Review the searches and lookups, then
   choose **Create 30 searches**. The number reflects your plan.
   Existing installations use **Apply**. With five-minute panels and all derived metrics
   enabled, new installations plan 30 searches and 6,486 starts per day.
   Under **Review the workload → Optional schedules**, skip messaging if
   your services use no brokers or queues, and skip comparison diagnostics
   if you have no alert migration to check. Skipping both brings a fresh
   plan to 26 searches and 5,334 starts per day. You can add either
   group later. Review owners and bindings under **Review access and
   workspace changes** before applying.
   Upgrades retain the time-series cache and separate percentiles if installed
   (35 active searches and 7,926 starts). The [optional migration](docs/development.md#group-latency-schedules)
   reduces that to 31 active searches and 6,774 starts. Backend work is additional. Schedules run with the browser closed.
   Operators can check the installed plan with `npm run search:load`
   from the matching repository checkout.
4. **Metrics backfill** is optional. Choose **Skip for now** to start exploring
   immediately. To populate earlier charts, choose **Backfill last 24h**,
   check the source and confirm **Write metrics**. Keep the tab open until
   the results appear. APM fills history before each metric's first sample.
   It leaves gaps between existing samples alone. Historical writes use Search
   capacity and cannot be undone. Avoid overlapping runs.

You can also run **Metrics backfill** later from **Configuration → Diagnostics**.
APM offers dataset acceleration
only for the supported `otel` Lakehouse Engine source. Cribl Lake sources
skip acceleration. New metrics
arrive automatically as scheduled searches run.

### 4. Verify the first trace

1. After **Setup complete**, choose **Find traces** and select a recent
   request. The app verifies the saved search definitions immediately.
   Trace Search can read your spans while the first exports run.
2. Check that the waterfall has the expected service, operation, duration
   and caller. Compare the same period in **Service Map**. A single-service
   trace may have no outgoing dependency. On the active dataset choose
   **Copy trace link** in the preview to share a three-minute window
   with another authorized responder.
3. After two cycles, select **Check recent runs** in Diagnostics to review
   request samples, alert commits and incident membership. Confirm notification
   delivery separately. If Services is empty, check the source and time range in **Trace Search**.
   If recent spans exist, check **Configuration → Setup** and Search History
   for denied, delayed or failed jobs. A blank chart during warm-up cannot
   establish that a service is healthy.

The provisioned searches evaluate health and group related alerts into
incidents. The scheduled backend writer requires an explicit ownership and
authority transfer. An upgrade keeps the existing writer. Verify the first
completed evaluation before relying on alert coverage.

## Manage applications in the v0.24.0 pilot

Use the pilot in a **trusted workspace**. All members can see the registry,
and selecting an application does not restrict Cribl permissions. Have one
operator edit registrations or monitoring settings at a time. Review the
[validation results and limits](docs/sessions/2026-12-22-live-application-isolation.md#repeat-on-installed-0236)
before enabling a second monitor.

Open **Applications → Manage applications**. Your existing source appears
as **Installed**. The name initially matches its dataset. Renaming it leaves
its searches, history, alerts and bookmarks intact.

1. Choose **Add application**, enter a shared display name and use
   **Browse datasets** or **Dataset View → Browse Dataset Views**.
   You can also enter a known ID when listing is unavailable. View support
   is experimental and requires permission to read that view.
2. Review the name and source before confirming. Everyone using this APM
   installation can see the registration. Keep secrets out of both fields.
3. Choose **Open preview**, select **Check last 15 minutes**, then pick a
   sampled service and **Preview trace**. **Copy application link** shares
   the selected application. Recipients run their own checks.

Click an application name to edit its settings. Changing a preview source
permanently retires its old link. Changing the installed dataset requires
the same review as starting over from Configuration. APM deletes the
listed searches, starts new history and returns to setup to rebuild.
Existing source and event datasets remain in Search.

Each tab has its own selection. For continuous monitoring of a second
**dataset**, click its name, choose **Set up monitoring** and confirm the
registration. Choose **Open** to check telemetry, prepare event storage
and review the scheduled workload. The first confirmation reserves the
application ID. You still need to approve storage and create the searches.
Dataset Views support on-demand reads only.

**Map existing telemetry.** In **Manage applications → Map telemetry**, select
logs, numeric metric events or spans. Choose a supported Search dataset
and **Inspect fields**. APM reads up to 200 events into your browser.
Review field assignments manually or open **Optional ARE suggestions**.
Check the inventory first. Only field names, types, counts and role
descriptions go to a retained mapper session when you click **Ask ARE**.
Keep sensitive information out of field names, filters and view IDs.

For a shared log dataset, limit the mapping to an exact program value.
Assign its service explicitly or use **Find services** to pick a name
observed in a direct application. Review coverage, exclusions, group
names and the generated query. **Create private view** saves an all-time
projection, including selected message content and filters. APM checks
the result in two windows before offering **Review link** and **Confirm
link**. Choose an existing application or create a preview application.
The link is shared in APM. Sharing the private view is separate.

Choose **Applications → Data sources** for the application, then **Manage**
on a view. Inspect its field assignments and generated KQL. **Test mapping**
checks two recent intervals. **Edit mapping → Inspect fields** restores
the choices against a fresh sample. Preview and create a private view with
a new ID. Review the destination and confirm replacement to switch everyone
to the new revision. Use the revision menu to restore an earlier view.
Unlinking keeps the view in Search and its revision history in APM.

Choose **Explore** for a single view or **Explore services** to compare
linked sources. **Services** groups logs, metric events and
spans by exact mapped service name within this application. Any combination
works. Use **Add telemetry** from a service to attach another source.
If names differ, filter the source to one service and assign its canonical
name. Scope overlapping names by environment or namespace before linking.

For structured logs, review the suggested duration, reported rate, units
and host fields. **Overview** shows log volume, warnings and errors.
**Services** compares each source with the previous interval. Log errors
alone cannot establish a request failure rate. **Check host metrics** uses
a stable machine ID and the observed placement window for CPU and memory.
Existing views keep their original fields. A new reviewed view can supply
missing measurements.

Mapped metrics use the Metrics explorer. For spans, **Request health**
shows incoming requests and **Service Map** shows observed dependencies.
On a monitored service, choose **Compare linked evidence** before starting
an investigation with those aggregates. The Investigator can query the
monitored dataset. Linked views require permission to read their definitions.
Native Metrics Datasets still use PromQL. Linking a view leaves scheduled
monitoring, alerts and history intact. See [coverage and recovery](docs/sessions/2026-12-24-application-sources.md).

The [monitoring pilot](docs/decisions/0003-application-monitoring.md)
keeps the installed writer and uses scheduled Search for other applications.
Each has its own Configuration, derived metrics, searches and event history.
Native engine metrics lack application identity and appear only in the
original application. In an additional application choose **Monitoring
settings and source change** to review a reset. Old links to the retired
ID expire. A reset keeps the display name of an additional application.

Review the [operational limits](docs/sessions/2026-12-22-application-monitoring.md)
and [scheduled workload estimates](docs/sessions/2026-12-22-live-application-isolation.md)
before adding monitors. The registration limit does not guarantee capacity.

## What you get

- **Overview** — system health at a glance: detected issues, golden
  signals, services needing attention.
- **Services** puts regressions first and separates them from other observed
  errors. Search by name or select a health filter. Open a service to compare
  request rate, errors and latency, sort operations, inspect instances and
  explore traces, logs, error groups and dependencies for the same time range.
- **Service Map** shows parent/child calls, messaging edges and database
  peers observed on client spans. Peer latency is measured at the caller.
  The default **3D** view spreads call stages horizontally and separates
  branches in depth. Drag to orbit or toggle **Orbit**. **Callers** isolates
  the upstream path. Graph and Isometric remain available. Browsers
  without WebGL 2 open Graph automatically.
  - **Traffic** moves dots from caller to callee. Faster dots indicate
    more calls relative to other paths in the same lookback. They represent
    aggregate volume. Pause them independently of the camera. Traffic starts
    paused when the browser requests reduced motion.
  - Larger waves show higher path p95 latency. Yellow, amber and red paths
    show observed errors above 0%, at least 1% and at least 5%, respectively.
    Path colors describe the selected window. Service alerts separately
    consider changes from baseline. Select a service to see calls, errors
    and p95 by connection under **Dependencies**. Dashed paths show messaging.
  - **Placement** uses observed Kubernetes attributes when available.
    Choose a workload and switch between **Workload** and **Nodes** to
    see where that service's pods run. **Inside pod** shows the selected
    service's container and process observations. Outside Kubernetes,
    **Inside host** shows instances with overlapping observation windows.
  - **Map guide** ranks nearby evidence at the bottom of the view.
    **Enable AI suggestions** shares map service names, call relationships
    and aggregate metrics with Cribl Copilot as you navigate, until stopped
    or you leave the map. Choose a suggestion to follow it. **Ask Copilot**
    sends this context and your question for a single navigation action.
    Both forms of navigation support Undo.
- **Traces** supports attribute filters, session grouping, waterfall details
  and structural comparison between traces.
- **Logs** supports service-scoped log search with severity and text filters.
- **Metrics** opens the native Cribl Metrics catalog. Choose **Search dataset**
  to explore older metric rows. Filter by service, group by a discovered
  label and compare the latest, minimum, mean and maximum values. A link
  to a configured chart retains its source, metric, time range and filters.
- **Alerts & Incidents** — server-evaluated alerts (error rate,
  latency regression, traffic drop, silent service) rolling up into
  incidents; each incident has a warroom page with the summary
  narrative, AI investigation findings, member services, and a
  timeline humans annotate directly (notes, status, severity,
  close/reopen).
- **Errors** — error-class rollup with noise filtering.
- **Investigate** — start from a service, alert, incident or trace, or ask a
  question directly. Use browser Copilot or the optional server Investigator.

## Working across instrumentation changes

In **Traces**, choose a lookback covering the rollout. Add a filter and type
a suffix such as `product.id`. Select a single observed key for an exact
match or a comma-separated group for a search across aliases. Standard HTTP
and RPC shortcuts check both generations of semantic conventions. Spotlight
probes up to nine dimensions. Suggestions come from a bounded sample of up
to 5,000 spans and can miss rare keys. You can always type a known key.

**Group by session** places matching traces next to one another when their
spans agree on one nonempty session ID. Labels are local to the results.
Traces with missing or conflicting IDs stay separate. A span or session
does not establish that a transaction finished.

In **Metrics**, try `cart.add_item.latency` or `runtime`. Matches retain
their original names and series. Check units before comparing charts.
Services with the same name still share service-level aggregates.

For the read-only [environment inventory](FAILURE-SCENARIOS.md#environment-inventory),
run `npm run --silent eval -- --inventory` from the repository. No flag
service or Jaeger connection is required by the installed app.

## Access and data

A fresh installation combines member permissions with the app-wide grants
listed above. Members need Search access. Setup also needs permission to manage
scheduled searches, lookups, dataset configuration and any enabled
notifications. If a request returns 403, ask an administrator to check
product permissions and the installed app’s Strict mode setting.

For manual server investigations, open **Configuration → Workspace → Server-side
investigations** and confirm the switch for this installation. In **Investigate**,
enter a question and press **Enter**. Clicking **Investigate** on a service
or alert starts a session immediately using its context and time range.
For service questions, the agent starts with metrics, then samples spans
on the configured dataset. Keep the session open for automatic approval
of bounded KQL jobs. Review the charts, trace waterfall and summary.
A **Partial** session has missing or unreadable results.
Reopen a session from **Recent sessions** to resume. Cribl retains questions and
reports, so keep secrets out of prompts. Browser Copilot is available in both
configurations. Automatic investigations are off and APM declares no external
proxy destinations.
See [upgrade and cleanup](docs/server-side-investigations.md) for workspaces
that used the former integration.

Share links under `/apps/a/apm/` with members who have access. Safari
opens the app entry screen when following a shared link.

## Developing

Building or contributing to Cribl APM? See
**[docs/development.md](docs/development.md)** for the local dev loop,
architecture, deploy-from-source, and project layout — plus
[AGENTS.md](AGENTS.md) (platform reference) and [CLAUDE.md](CLAUDE.md)
(repo conventions).
