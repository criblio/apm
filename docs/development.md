# Developing Cribl APM

Start with [AGENTS.md](../AGENTS.md) for platform rules and APM exceptions,
[CLAUDE.md](../CLAUDE.md) for releases and testing, and the
[Search playbook](cribl-app-skill/skill.md) for KQL and provisioning.

## Live Preview

1. Use Node 24 (`nvm use`). The 1.4.0 CLI declares Node >=22.23.5, a
   higher minimum than the [Quick Start](https://docs.cribl.io/apps/quickstart/).
   Run `npm ci` and `npm run dev`. Dependencies come from public npm.
2. As a Workspace Administrator in a development workspace, open Apps →
   Create App. Reuse the ID `apm`, advance to the scaffold step and select
   Live Preview. Keep Vite running. Opening localhost alone lacks Cribl auth.
3. Use Chrome, Edge or Firefox. Allow local network access for your Cribl
   origin. Inspect the iframe console and redact sensitive values. Reload
   the Cribl tab after build changes. Restart Vite when switching workspaces,
   organizations or environments. Test Safari with an installed bundle.
4. Check browser history and reload a shared link under `/apps/a/apm/`.
   Keep only non-sensitive state in the URL. Safari uses memory routing.
   The Playwright helper takes the iframe path `/app-ui/apm/` instead.

## Code and checks

- `src/App.tsx` connects React Router and Capra. Use the Page Templates
  linked from [Capra](https://capra.cribl.io/llms.txt) and PostCSS `token()`.
- `src/api/cribl.ts` re-exports the framework Search client.
  `queries.ts` constructs KQL, `search.ts` orchestrates requests and
  `transform.ts` maps OTel rows. Reuse `@criblio/app-utils` for shared
  behavior. Provisioned searches, lookups and metrics cache panel data.
- Run `npm run verify` for lint, Vitest and project type checks. Run
  `npm run security:static`, `npm run package` and `npm run inspect:pack`
  for release changes. Validate UI through Playwright in a test workspace.
  Include constrained access, empty data, and interrupted requests.
- Use the [parity checks](sessions/2026-12-17-parity.md#running-the-checks)
  to replay historical alerts, preview a decision without exporting it,
  or compare both Investigators on fixed windows. The live Investigator
  check consumes model quota and retains Server sessions. The harness
  checks tool attempts against all eight planned metrics reads, including
  calls that never produced charts. It rejects a capped waterfall.
- Historical replay reads up to six completed hours at five-minute cadence.
  Full events contain the original sensitivity, counts, p95 and counters
  from before the decision. The first row can be scored. Replay uses its
  own predicted counters thereafter. A quiet, healthy operation can skip
  cycles. Active operations and services must be continuous. Older events
  require a seed and cannot independently establish latency parity.
- The package requires empty external proxies, six app-wide GET grants
  and POST on the saved-search and job collections.
  Inspect [agent permissions](server-side-investigations.md) separately.
  Keep the agent definition in `config/agents/apm/` so the SDK packages
  it with the existing installation.

## Application isolation

Follow [ADR 0001](decisions/0001-application-identity.md). Resolve registered
IDs through `src/api/applications.ts` and pass the selected source explicitly
to preview queries. Keep the framework dataset, event binding, policies,
provisioner and legacy routes pointed at the installed application.
Application switching must never call the start-over flow.

Build the app, then run `npx playwright test --config playwright.local.config.ts tests/local/applications.spec.ts`.
The fixtures supply the shell base for nested links, record all writes and
reject unexpected traffic. For host verification, use a trusted workspace.
Review and cancel a registration to test the editor without changing KV.
Use synthetic data for screenshots. Follow the [mapper checks](sessions/2026-12-23-map-telemetry.md)
and [ADR 0002](decisions/0002-telemetry-mapping.md). Run the ordinary application
tests without an agent or live view. Reserve real publication for approved
temporary IDs. View-backed monitoring remains out of scope.

### Benchmark a Dataset View

Use a development workspace with the application's primary lookups, event
dataset `apm_events` and a steady OTel fixture. Use an existing pass-through
view over the same data. The CLI principal needs read access to both sources
and permission to submit Search jobs. Verify member access separately in the
installed preview. See the [test record](sessions/2026-12-22-dataset-views.md).

```sh
npm run search:views -- <direct-id> --baseline
npm run search:views -- <direct-id> <view-id>
```

Each invocation picks two closed minutes ending ten minutes before the
current minute. Allow for 72 private Search jobs for the baseline or 142
for the pair. Jobs run sequentially. Search retains private job history and
results, including the sampled telemetry. Console output contains only
probe names, outcomes and aggregate statistics. The command never creates
a view, changes subscriptions, exports data or provisions schedules.

A nonzero exit signals incomplete checks, a failed or differing probe, or
a paired run without a discoverable dataset metric. Check the last probe
and Search history before rerunning. Review every `empty` and `sample` line.
An equal count only establishes cardinality. Check `comparison` for which
probes compare full rows. Missing cost counters are reported as `null`.
New fixtures must also exercise nonempty error, dependency and metric paths.

## Updating the scaffold

Dependabot proposes weekly CLI updates. Vite loads the CLI's shipped
configuration and adds dependency deduplication. The asset path is internal,
so exercise preview on every bump. Use the [official starter](https://docs.cribl.io/apps/quickstart/)
or the [Search framework](https://github.com/criblio/cribl-search-app-framework)
for a new app. APM consumes the published framework packages.

From a clean commit, run `npx @cribl/apps@latest upgrade`, then `npm install`.
Review both managed instruction blocks, Vite changes, the lockfile, the
CLI engine requirement and the generated scaffold marker. The CLI release
and scaffold version can differ. Keep the Search-specific dedupe list.
Do not ship sample functions, schedules or grants. The inspector verifies the
packaged policy and deploy also verifies the server preinstall response.
Both enforce GET on `/m/default_search/search/saved`,
`/m/default_search/search/saved/*`, `/m/default_search/search/query`,
`/m/default_search/search/datasets/*`, `/m/default_search/search/srr/exportToSearchEngine`
and `/m/default_search/search/srr/exportToLookup`.
Search checks the last two grants when exporting to a Search dataset or a lookup.
They allow writing across accessible datasets and overwriting accessible
lookups. Review who can use the
app before upgrading. The query route can execute inline
or saved queries. The comparison only reads its verified cached projection.
The alert evaluator reads its own job receipts through the same route.
The dataset grant covers all dataset IDs and their children. It can expose data
outside the configured dataset through APM. Limit app sharing accordingly.
Track administrator-approved bindings in
[SEARCH-17152](https://taktak.atlassian.net/browse/SEARCH-17152).
Keep the group literal. POST is permitted only on the saved-search and
job collections. Every member can exercise those grants through the app.
Installation review must account for unrelated scheduled searches and jobs.
In staging the collection alone returned
zero visible entries while the CLI matched all 34 planned searches. Missing
visibility can look like missing resources. Never use this preview alone to
authorize creation. These grants apply across the app and may reveal unrelated
definitions to members. Track the replacement under SEARCH-17151.
Replace it with installation-scoped access when available. Keep the current
authorization mode and keep update and deletion grants out of the app policy.
Review authorization changes separately with an admin.
Repeat the checks above and test Live Preview. See the
[Builder Guide](https://docs.cribl.io/apps/builder-guide/).

## Packaging and deployment

APM pins the archive to the committed app version. Bump it for a new
release and promote the exact tested `build/apm-<version>.tgz`. Admins
use Add App → Import from File for new installations and Upgrade for
existing installations. Check App user sharing and the installed API mode.

`npm run deploy` uses the target and OAuth credentials from local `.env`,
installs the archive and reconciles searches. Confirm the intended
workspace before running it. Preview reconciliation with
`npm run provision -- --dry`. Keep CLI credentials out of the iframe.

## APM event storage

| Data | Destination |
| --- | --- |
| OTel spans and logs | The Search dataset in `settings/app.dataset`, default `otel`. It can point at Cribl Lake through federated Search. |
| Cribl Metrics and span-derived time series | The engine-managed `metrics` dataset. |
| Alert observations, transitions, incident actions, investigation links, deployments and validation events | A Search log dataset, `settings/app.eventDataset`. First installs use `apm_events`. |
| Scheduled result snapshots and membership projections | Existing `$vt_results` and Search lookups. |
| Settings and preferences | App-scoped KV. Agent sessions stay with the agent runtime. |

### First install

A fresh install opens the dedicated `/setup` guide from Overview. Deep links and
existing installations keep their destination. **Exit to Configuration** opens
the regular settings page. **Open setup guide** or **Resume setup** returns
to the next step based on shared settings, verified event storage and the
current schedule inventory. An unsaved dataset name stays in the current tab.

The last step offers **Metrics backfill** when metric exporters are enabled.
Skipping it runs no coverage queries or exports. The guide and Configuration
share the browser backfill runner and its progress within the tab. Confirming
rechecks the source, event binding and scheduled plan before checking coverage.
Separate tabs and CLI runs do not share this guard. Never run concurrent
backfills for the same families. Reopening the guide never replays a write.

Use [the collector guide](connect-opentelemetry.md) to route OTLP to
Search. **Browse datasets** loads up to 100 dataset IDs with the member's
list access. No new collection grant is required. A known ID can be typed
even when browsing is denied.
**Check last 15 minutes** or **Check last hour** runs one bounded Search
against the draft, plus one event check if the span query returns no rows.
**Preview trace** looks up at most 100 projected spans within 90 seconds
of the chosen span on either side. Preview runs need Search job access.
They never change the shared source or provision anything. Only the active
source has service and time-pinned trace links.

Setup calls `lifecycleStatus` directly. A separate Search read verifies
every page of saved searches. Counts from the backend alone cannot identify
existing writers or their event destinations. If the list is denied,
incomplete or takes longer than ten seconds, **Retry setup check** repeats
both checks and keeps the draft. Preview remains available. Setup never
forces a scheduled writer to run.

Choose **Continue to event storage** and confirm both names. APM creates the event dataset
through Search and verifies its placement before saving both names together
in `settings/app`. Review reuse if an interrupted attempt already created
the dataset. Review the workload and access summary, then preview and
create the scheduled searches. The initial confirmation uses the shared
provisioner and stops if settings or searches changed. Setup verifies
the saved definitions immediately. Review any partial install in the
maintenance panel before applying further changes. After two cycles, use **Check recent runs**
under **Diagnostics and optional tools** to compare the current definitions to
visible history. The [outcome checks](sessions/2026-12-19-setup-verification.md)
also verify metric output, alert commits and incident membership. Verify
delivery independently at the destination.

Before provisioning, **Optional schedules** can omit the messaging
and manual decision comparison groups from new plans. The flags
`omitMessaging` and `omitComparison` in `settings/app` affect the CLI,
browser, backfill and lifecycle preview. Default is false. Any visible
member keeps its entire group in the plan. To restore, include the group,
save and reapply. Do this before a comparison handoff. Never use these
preferences to remove installed searches.

Run `npm run search:load` for a point-in-time report. To measure a full
day from now, run `npm run --silent search:load -- --observe-minutes 1440`
from a matching checkout with operator access. Each line is a cumulative
aggregate. Use the final line, never sum successive reports. See the
[outcome checks](sessions/2026-12-19-setup-verification.md#measure-unattended-work)
for coverage limits and expected overhead.
[First-run verification](sessions/2026-12-18-event-migration.md#first-run-setup)
covers an empty workspace and a lost response. Creating a dataset
can incur charges. Check access for operators and readers, and review retention
in Search before writing events. Keep at least seven days for incident
recovery, plus the history you want to query. APM requests 30 days on
creation and configures the accepted timestamp range from 30 days ago to
one day ahead. Existing datasets keep their own retention. See [Search datasets](https://docs.cribl.io/search/create-search-datasets/)
and the [Search API](https://docs.cribl.io/cribl-as-code/api-reference/control-plane/cribl-search/).

The equivalent CLI preview is `npm run provision -- --dry`. A normal
`npm run provision` (also run by deploy) creates storage for an empty
installation with no saved settings and an existing `otel` source. For a
different source the operator can preview with
`npm run provision -- --dry --first-install --telemetry lake_spans`
and repeat without `--dry` to provision. Replace `lake_spans` with the
actual telemetry ID. This option cannot redirect an installed source.
If a new installation already has
settings or a previous setup created the dataset, check that there are no
existing APM searches or history to preserve. Preview with
`npm run provision -- --dry --first-install` and explicitly apply with
`npm run provision -- --first-install`. This also provisions searches and
runs the usual canaries and metrics backfill. Never use that flag to migrate
an existing installation.

The signed-in operator or CLI identity needs Search metadata access,
including GET on `/m/default_search/search/local_search/engines/{id}`, and POST
on `/m/default_search/search/datasets` to create storage. These are not
new app-wide grants. Use the operator CLI if Strict mode blocks setup.
No hook, scheduled function or page load creates a dataset.

Setup checks the complete visible inventory and probes the three writer
IDs before creation or reuse. Setup resolves the engine of `metrics`
and checks that engine by ID. The Leader requires `engine` and
`retentionPeriod` in the create request. APM reads back the resulting
engine, provider, log type, ID, retention and description before saving
the binding. Never repurpose another team's
dataset. If creation is ambiguous, check Search before retrying. An existing
dataset must have the expected APM description and placement for first-install
reuse. A missing configured dataset stops provisioning. Recover it before
continuing. Removing APM or its searches does not remove the event dataset.

### Change the telemetry dataset

Changing sources in **Configuration** starts a new installation for everyone.
Use an administrator with access to the APM searches and notification inventory,
permission to create datasets, delete and create saved searches, and write
the shared app settings. Coordinate with other administrators before starting.

1. Choose **Telemetry dataset** first. Enter the new source or use **Browse
   datasets**. Preview a trace if needed. The previous source can be offline.
2. Select **Review changes**. Check the exact search IDs and proposed event
   dataset. Cancel or edit the source to discard the review. Resolve any
   notification bindings in Search before trying again.
3. **Start over with** the selected source is irreversible. APM creates and
   verifies a fresh log dataset on the metrics engine, deletes the listed
   searches, then saves both dataset IDs in `settings/app`. Other preferences
   survive. Custom edits, cached results, schedules and ownership can be lost.
   If setup stops, reload Configuration and inspect the remaining searches
   and any newly created dataset before retrying. These steps are separate
   API calls and cannot be rolled back together.
4. Select **Preview plan** and **Create … searches**. Alerting pauses until
   schedules run. Fresh provisioning uses the scheduled Search evaluator.
   An administrator can opt back into backend evaluation through the usual
   ownership handoff. Reload other open APM tabs.

Each reset uses a new `apm_events_r<id>` dataset and the same unique suffix
on its APM metrics and lookups. Returning to a former source starts fresh
again. Existing datasets, metrics and lookups remain subject to their own
retention and may still incur charges. Native metrics remain workspace-wide.
Review any external dashboards that query APM series directly.

### Reconnect existing APM history

After a reinstall, Search can still have APM schedules even when the app's
settings are gone. Configuration pauses provisioning if the installed event
destination differs from the active setting. A missing event setting falls
back to the telemetry dataset, which defaults to `otel`.

1. In **Configuration**, keep the original **Telemetry dataset** selected.
   Under **Reconnect existing APM history**, expand **Installed
   searches and datasets**. Verify the names against the installation you
   intend to keep. APM checks `criblapm__home_alerts`, `criblapm__incident_grouper`
   and `criblapm__deploy_events`. For backend alerts the verified publication
   definition identifies the telemetry source and event dataset.
2. Select **Review recovery**. If the names are correct, choose **Confirm
   and reconnect**. Coordinate with other administrators during this step.
   APM checks storage and the complete search inventory, reads the latest
   shared settings, updates only `dataset` and `eventDataset` in `settings/app`
   and verifies the result. The KV read and write are separate operations.
   If the outcome is unclear, reload and check the values before retrying.
3. Check **APM event storage**, then **Preview plan**. Review any changes
   separately. Recovery leaves searches, ownership, event records and
   notification bindings in place. Check ownership before relying on a
   private schedule from a prior installation.

If the searches disagree or one cannot be verified, ask a Search administrator
to review the three definitions, dataset access and visibility. Retry the
setup check after correcting the cause. Keep both datasets and all searches
intact during review. Moving history to a new dataset requires a separate
migration.

### Upgrades and migration boundary

A missing `eventDataset` preserves existing query text and the original event
destination. To switch telemetry, use [Start over](#change-the-telemetry-dataset).
The active backend takes both from the exact app-owned alert definition,
so changing shared KV alone cannot redirect its exports.

Upgrading does not move history. A legacy installation already pointing at
Lake with no writable history needs separate operator review. Do not edit
KV to switch destinations. The [operator staging workflow](sessions/2026-12-18-event-migration.md)
prepares storage and verifies bounded windows independently of activation.
Only the explicit operator switch changes the six definitions and the
shared binding. It checks historical coverage, recent event fingerprints,
cold incident recovery and a quiet interval. Keep both datasets through
post-switch verification. See the [original design](sessions/2026-12-18-event-storage.md).

## Review saved-search ownership

Run `npm run provision:ownership` using the same credentials as the provisioning
CLI. Add `-- --details` for search IDs and classifications. This command only
reads backend status and the visible saved-search inventory. It refuses
inconsistent pagination and a changed installation ID. It never prints
creator identifiers, installation IDs or queries.

Only a matching `appOwner.appId` and `appOwner.installationId` identify the
current installation. The standalone `appId` field is usage attribution.
`creatorOnly` means Search returned a creator without app ownership.
Treat these rows, unknown owners, other apps and prior installations as
requiring review. The report neither adopts searches nor issues receipts.
Filtered results can omit resources. Never use absence as approval to create.

### Move a private schedule to APM

Use **Configuration → Diagnostics → Search ownership** after provisioning or upgrading.
Older installations may need to apply the current provisioning plan first.
Check for local edits before applying it. The ownership review accepts a
matching user-created search whether it came from Settings or the CLI.
An attributed app ID alone does not establish ownership.

Start with the three read-only producers verified in
[staging](sessions/2026-12-17-search-handoff.md). They are
`criblapm__sysarch_dependencies`, `criblapm__home_service_summary` and
`criblapm__svc_operations`. Moving them changes who can see cached data.
Check access with a representative user. Version 0.21.9 also allows
`criblapm__home_alerts` and then `criblapm__decision_inputs`.
These two transfers require operator access to scheduled Search history,
private job results and required lookups. APM checks for recent app-owned
inputs and a completed current run with at least 20 seconds to the next
tick. This does not lock the scheduler. Wait for actual completion, as
[jitter can delay a run](sessions/2026-12-17-scheduled-export.md).

Verify unique evaluation events in the dataset after moving the evaluator.
If they are missing, restore the original writer under the operator before
continuing. Never run a second writer alongside it. Confirm a fresh
comparison includes the new alert IDs. Leave incident searches with
the operator until [private recovery](#recover-private-incident-state).
Private incident rows can be absent
in an app-owned comparison even when alerts match. Treat this as partial.

1. Pause concurrent CLI deploys, provisioning and Unprovision. Review only
   one search at a time. Use a Search administrator who can see every
   notification binding. Back up any local changes and check the last
   scheduled run in Search History.
2. Choose **Review ownership**. Confirm the exact ID and schedule against
   the current plan. A mismatch, foreign owner or notification requires
   review outside the migration. Keep customizations intact.
3. **Delete and recreate** permanently deletes the old definition with
   the operator's permissions. APM creates the same ID and checks native
   ownership. History, original creator and cached results may be lost.
   Keep the page open. No cron retries this operation.
4. Check for a new completed private run in Search History and verify its
   data before moving a dependent search. A matching definition alone
   is insufficient. Empty results can mean an upstream owner mismatch.
5. On a timeout, recheck the exact ID and owner first. Do not retry an
   ambiguous write. If a privileged operator confirms the ID is absent,
   preview Provisioning and restore only the reviewed missing definition.
   Restoring as a member requires a fresh handoff later.

The CLI shares this workflow. Run `npm run provision:migrate -- --review ID`
and use `--delete-and-recreate ID` only after explicit confirmation.
The CLI checks the active installation independently. Never use Unprovision
to transfer ownership. Keep the comparison separate from the alert writer.

After the first app-owned projection completes, compare its counts using
both the operator and the installed backend.

```sh
node --env-file=.env --import tsx eval/replay.ts --cached --compare-app
```

The command never forces a new run. `sameReport: true` means both readers
returned the same aggregate report and evaluation time. Missing coverage
or a decision mismatch still exits nonzero. If a new cache arrives between
reads, repeat the check once the schedule settles. Count each evaluation
only once. Confirm the writer's event IDs in the dataset independently.

### Recover private incident state

For an installation that passed the alert checks above, use the operator CLI
for the incident phase. Keep Settings, other provisioning and CI idle. Each
command that transfers an ID requires specific approval. Recreating a search
can permanently lose cached output, creator identity and history. Verify the
operator can restore the exact original definition, including PATCH, and
that the private output will be accessible to the intended readers.

1. Review `criblapm__incident_grouper` and use the individual
   `--delete-and-recreate` command above. Verify its next private run.
   A quiet cycle can have zero attachments. Confirm the regular evaluator
   and dependency searches remain current.
2. Review `criblapm__incidents_state`. Running the ordinary incremental
   definition against an empty cache loses all members that last fired
   before its one-hour window. Test the recovery read while the original
   search is intact.

   ```sh
   npm run provision:migrate -- --prove-recovery criblapm__incidents_state
   ```

   The trial reads retained events back to the oldest active or archived
   member with a 30-minute margin. It requires a five-minute or slower
   cadence, up to seven days of history and 1–1,000 complete member rows.
   Stop if the full result differs, a job is unfinished or the operator
   cannot see private output. Wait for the next completed cycle if the
   transfer window closes.
3. With explicit approval, run the command below early in a quiet interval.
   It repeats the proof before deletion. APM recreates the same ID with
   the temporary recovery query. Keep the process open. After a matching
   private run the operator restores the original one-hour definition by
   PATCH. No app-wide PATCH grant is needed.

   ```sh
   npm run provision:migrate -- --recover-and-restore criblapm__incidents_state
   ```

   **If interrupted**, inspect the definition, owner and latest job before
   another action. The temporary query is expensive and continues to run
   until restored. If the ID is missing, recover under the original operator.
   For an existing verified recovery definition, compare the completed
   private output with the retained state before restoring the normal
   definition. Check for edits and bindings again. Preview provisioning
   and obtain approval for the exact restoration. Never blindly retry a
   timed-out write. If access is denied, stop and restore under the operator.
4. Check the next normal run for membership, severity, override and count
   continuity. Verify the existing export can read the new private results.
   Review and independently transfer `criblapm__incidents_export` only
   after confirming the live lookup matches the non-closed members and
   the installed policy grants lookup export. Without that capability
   Search can deny recreation even with the saved-search POST grant.
   Verify the next export and compare the latest decision inputs under
   both identities. A missing service health row can still prevent scoring
   an archived incident.

The comparison reads the latest fold and at most one previous generation
of membership from its own cached output. The earlier rows let it check
correlation against the state before a fire. It ignores duplicate runs,
does not copy a carried row again and rejects an oversized prior projection.
A missing or stale prior snapshot can still leave a fire unscored.

## Transfer alert evaluation

Before upgrading, review the package, preinstall guard and app membership.
The grant `POST /m/default_search/search/jobs` lets any member submit arbitrary
jobs through APM. The backend reads only its own receipts with the existing
query GET. The job creation body keeps measurements out of URLs. The
agent's separate policy cannot authorize backend functions.

After the grant review, use the [handoff checklist](sessions/2026-12-18-alert-authority.md).
The switch replaces the definition of `criblapm__home_alerts` in place.
It can interrupt alerting. Published events are permanent. The command
requires the exact app-owned source, an unmodified inventory, no bindings
on the writer and a settled schedule. Never run it alongside another
deployment, configuration change or handoff. Verify the current owner and
complete definition after an ambiguous response before doing anything else.

### Reduce publication jitter

An operator can opt in on a settled five-minute installation using the
backend alert writer. Verify the current publication first. Run these after
the minute-two job completes, between 150 and 270 seconds after the tick.

```sh
npm run provision:alerts -- --verify criblapm__home_alerts
npm run provision:alerts -- --align-publication criblapm__home_alerts
```

The second command replaces just the app-owned alert view with the same
definition and `schedule.jitterPercent` set to zero. It needs a matching
installation, a verified full batch and no notification bindings. It
preserves custom nonzero jitter by refusing the change. With less delay
before the incident grouper, check the next two publications with
`--verify`. A last-minute or late export may still miss the scheduled read.
Use `--restore-jitter` with the same ID to return to workspace defaults.
Recheck jitter after replacing the view. Neither action changes the
evaluator, its debounce thresholds or any destination.

### Start five-minute alert evaluation earlier

After transferring authority, operators can advance the backend measurement
from second 60 to second 18. The five-minute cadence, rolling 15-minute
window, two bad samples to fire, three good samples to clear, minute-two
publication and minute-three incident grouping stay in place. A fault near
the end of the old window can first appear in the next measurement.
Measure decision time separately from time to notify.

1. Use the installed version of the CLI. Require a clean provisioning
   preview and no notification bindings on any of the four searches
   below. Record their current definitions. The three inputs must use
   workspace jitter. Check available Search capacity near the boundary.
2. With operator approval, run between seconds 150 and 270 of a settled
   five-minute interval. Avoid simultaneous deployments and configuration
   changes.

   ```sh
   npm run provision:alerts -- --early criblapm__home_alerts
   ```

   The CLI verifies the publication, runs a backend preview and sets
   `schedule.jitterPercent` to 4 on `criblapm__home_service_summary`,
   `criblapm__svc_operations` and `criblapm__home_alerts_prev`. This spreads
   starts over 12 seconds. It then updates the name of the app-owned
   `criblapm__home_alerts` view to select the earlier slot. All four
   queries and owners stay unchanged. A normal upgrade preserves timing.
3. Verify each of the next two completed publications.

   ```sh
   npm run provision:alerts -- --verify criblapm__home_alerts
   ```

   The evaluator receives two scheduled calls per five minutes. The
   unselected call reads the native view and exits without submitting a
   job. One measurement and one batch job remain the normal workload.
   If an early read sees a prior input or reference it waits until at
   least second 60 for one more measurement. Stale results, incomplete
   jobs and an uncertain export cannot trigger another write. Check for
   missing cycles and inspect the backend log if a check fails.
4. Restore standard timing before changing cadence, switching back to
   Search or downgrading. Use the same quiet interval.

   ```sh
   npm run provision:alerts -- --standard criblapm__home_alerts
   ```

   Restoration changes the view name first, then restores workspace
   jitter on the three inputs. If either operation stops partway through,
   check the actual definitions and owners before taking another action.
   Never replay an uncertain PATCH. With a standard view and only some
   inputs changed, restore only those inputs to their recorded defaults
   under operator approval. Recheck provisioning and the next publication.

## Group latency schedules

New installations use one scan for each of service latency and operation
latency. At five- and ten-minute cadence these gauges arrive one minute
later to allow late spans into the same closed measurement interval.
Alert evaluation keeps its own schedule. Existing split installations retain the original six schedules
until an operator runs the [migration](sessions/2026-12-19-grouped-latency.md).
The CLI requires the deployed app version for any change.

```sh
npm run provision:latency -- --group
npm run provision:latency -- --group --apply
# After a full scheduled interval and metrics ingestion
npm run search:latency
```

Applying pauses four old schedules and replaces the two p95 definitions
in place. A fixed first eligible minute prevents a cron change from
re-exporting the preceding window. Check the six IDs in the preview. Stop concurrent deployments
and configuration edits. Switching can briefly leave labels missing if
interrupted. Review the preview before retrying. Roll back an upgraded
installation with `npm run provision:latency -- --restore` followed by the
same command with `--apply`. No definition is deleted or created by
these commands.

## App lifecycle

The CLI builds the UI and six backend bundles as part of `npm run package`.
Two are lifecycle hooks. The HTTP handlers cover ownership, lifecycle,
alert evaluation and
[decision comparison](sessions/2026-12-17-backend-comparison.md). The
comparison reports counts only. Its input projection runs every five minutes, separately from the selectable Search cadence and the lifecycle schedule.

The lifecycle endpoint accepts POST from Settings and a 15-minute UTC schedule.
On first access it initializes the fixed `lifecycle/status` KV marker. On upgrade
the hook records the bundled version. A later call can complete a missed update.
An incompatible schema or inaccessible KV leaves existing data intact. Verify the
record and app-backend.log before retrying. This marker is advisory and never
authorizes work. Search reconciliation still runs through the CLI or Settings.
Uninstall logs retention of shared resources and leaves app KV teardown to Cribl.

After the KV check succeeds, the upgrade hook, schedule and Settings use
the same read-only saved-search comparison. It reads `settings/app` and uses
the CLI plan with at most five Search inventory requests. Settings and the
backend log show aggregate counts only. A matching search still needs ownership
review because this preview stores no receipts. The lifecycle handler
never uses the app's saved-search create or dataset export permissions.
A denied preview means the backend cannot list
saved searches. An unavailable preview can also indicate invalid settings,
an incomplete inventory or a timeout. Check these independently of KV readiness.
Use the provisioning panel or CLI for changes.

The build executes each bundled handler with simulated platform callbacks and
no browser or Node globals. Import shared dataset functions and `createStore`
from `@criblio/app-utils/backend-state` in backend dependencies to keep React
out of these bundles.

CI checks the backend deployment status separately from the version returned
to the iframe. For a disposable workspace, install without provisioning, wait
for the first schedule without opening Settings and inspect the lifecycle key.
Upgrade, then test a missed hook by restoring an older valid marker in the test
installation and selecting Check backend. Uninstall only the disposable app
and verify that shared resources and customer notifications are unchanged.


### Check the installed frontend

The deploy tool can skip upload when the installed version already matches.
Bump the candidate version before validating changed assets in staging.
The live CI smoke test reads the JavaScript entry filename from the
packaged archive and checks that the host loads it. Set
`APM_EXPECT_FRONTEND_ENTRY` to that basename when repeating the check
locally. This checks the frontend entry only. Verify backend readiness
and review the saved-search dry run separately.
