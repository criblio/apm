# Cribl APM roadmap

## P0 — Alert correctness and background noise

**Page on a meaningful deterioration from a service’s own steady state.**
A constant 8% error rate from bad code or user traffic deserves attention in
the service view. It should produce no new automatic alert. A jump from 8%
to 15% at adequate volume should produce one episode. Keep individual errors,
counts and traces available throughout. A service can be steady and still
violate a user-defined objective.

Reviewed December 13, 2026 against [0.19.5 and the full evaluation](docs/sessions/2026-12-13-shared-provisioning.md).
That run passed 66 of 127 UI and Search checks. The overall 0.65 score
includes prompt-sensitive keyword matches. It cannot establish precision.
The homelab continuously generates invalid product requests. Preserve that
workload as a negative control.

**Product direction.** Optimize for on-call engineers diagnosing production
incidents. Once alerts are trustworthy, prioritize onboarding, saved searches,
dashboards and integrations. In parallel, invest first in repeatable release
evidence, automated evaluations and framework upgrades.

| Sequence | Product outcome | Engineering work alongside it |
|---|---|---|
| Now | Change-based alerts, signal agreement and credible incident evidence | Replay and fault coverage, framework contract tests, stale-data and recovery tests |
| Next | First verified trace, reusable searches, starter dashboards, owner and deploy links | Install safety, least privilege, query concurrency and page budgets |
| Then | Error and trace diagnosis, routing, SLOs, infrastructure context and Investigator | Safe data handling, long-range rollups and provider review |
| Later | Cost analytics, profiling, user experience and synthetic coverage | Source, retention and privacy review |

[Product comparisons](#product-gaps-and-delivery-order) · [Engineering priorities](#engineering-priorities) · [Audit](#roadmap-audit)

### Alert evaluation handoff

The [backend evaluator](docs/sessions/2026-12-18-alert-authority.md)
now processes unfiltered operation inputs as well as service observations.
The existing Search writer stays active until an operator verifies the new
grant, previews the installed function and changes the existing evaluator
to a read-only view. Verify durable events, publication latency, retries
and rollback before general rollout. Keep incident grouping in Search.
Evaluate Lakehouse Engine and app KV separately for retention, cold starts,
concurrent writes, access control and history. Keep automated investigations off.

### Delivery order and acceptance criteria

1. **Detect changes first** (0.19.7 candidate). Compare filtered spans over
   15 minutes with the 15 minutes ending an hour ago. On the homelab,
   product-catalog measured 1.52% now and 1.53% in the matched reference.
   The full-hour reference returned 0.51% with similar raw rates. Track
   window-sensitive classification joins and sparse-service coverage.
   Remove the unconditional 5% trigger and distinguish a missing comparison from
   a measured zero. Apply volume, effect-size and sampling-noise checks.
   Carry the original counts through an error episode so the rolling window
   cannot learn the outage as normal. Retain two bad evaluations to fire,
   three good to clear, stable IDs, immutable events and retry suppression.
   Use the same thresholds for local comparisons and Investigator hints.
   See [policy](src/api/errorBaseline.ts), [evaluator](src/api/queries.ts)
   and [test cases](tests/helpers/errorSamples.ts).
2. **Prove signal quality on real traffic**. Record per-service reference age,
   sample counts, effective threshold, reason, current rate, change and
   recovery on the episode. Reconcile the Services metrics path, cached
   alerts, Overview and drill-in at identical timestamps and filters. Payment
   showed 0.00% in Services while Search had an alert. The [metric
   emitter](src/api/queries.ts) counts raw errors on SERVER and CONSUMER
   spans. The evaluator counts filtered errors on all eligible spans.
   Reproduce the difference at matched timestamps. Distinguish entry
   failures from originating failures in the UI, including sample counts,
   before changing thresholds. Show missing input, stale export and evaluation failure as
   unknown. A broken pipeline must neither page every service nor declare
   recovery. Verify aging past the 15-minute state window, skipped cycles,
   lookup refresh failures and dataset changes.
   [Staging evidence](docs/sessions/2026-12-13-change-based-alerts.md#concurrent-writer-found-during-validation)
   showed two copies of 17 evaluation IDs when a CI retry and scheduler
   overlapped. Keep the evaluator preview read-only in CI. Test concurrent
   schedules, detect duplicate IDs and reconcile conflicting snapshots
   before assuming exactly-once delivery.
3. **Measure precision and recall together**. Replay steady high noise,
   cold starts, partial ingestion, single spikes, stable minority errors,
   volume changes, gradual degradation, missing services, repeat faults and
   recovery. Capture how often healthy services page per service-day,
   time to detect and clear, missed labeled faults and duplicate transitions.
   Compare on the same windows with the old policy. Require zero firings
   on constant-rate controls, one firing and one resolution per sustained
   isolated change, and no loss of verified high-impact failures. Separate
   a missed detection from a missing workload or broken harness. The daily
   noise-budget search counts transitions. Its persistence flag is not a
   judgment of whether a page was correct.
4. **Detect changes hidden in averages**. Compare service, environment,
   version and bounded operation or error-class cohorts. Preserve visibility
   of a new 5xx or gRPC class when familiar 4xx traffic drops by the same
   amount. Normalize legacy and current HTTP fields. Validate the definition
   of a request against ingress spans and sampling. Today's denominator is
   eligible spans, so a trace can contribute several observations. Separate
   overlapping health signals when one stable service key masks the second.
   Carry pinned references through sustained latency and load changes too.
   Preserve the existing silence and fleet-loss guards. Add load spikes,
   gradual latency drift, and distinct no-data handling for sparse services.
5. **Evaluate seasonal and trend models in shadow mode**. Start with the
   experiment below. Promote only with evidence that it improves on step 1.

### Can server-side functions improve detection?

Yes, especially for recurring traffic cycles. The first comparison needs
counts already present in scheduled Search. It runs without an open browser
and costs no additional scheduled scan. A fitted trend alone can absorb
a persistent outage. The current pooled variance is a heuristic because
spans and consecutive windows are correlated. Its thresholds are starting
values to calibrate, not a confidence guarantee.

- Collect compact, deduplicated five-minute buckets per dataset, service and
  signal with counts, latency, coverage and configuration revision. Separate
  ingestion time from event time. Exclude incomplete buckets, maintenance
  and open incidents from training. Retain a last-known-good reference.
- Compare a robust seasonal median with median absolute deviation against
  a volume-weighted binomial regression with time-of-day and weekday effects.
  Compare a slope or exponentially weighted residual for slow changes. Fit
  on past buckets only, hold out later weeks, and test weekend traffic,
  deployment shifts, low counts and outages longer than the reference.
  Require several complete cycles before using seasonality. Fall back to
  the short-window policy when history or the model is unavailable.
- Prototype a bounded scheduled [Cribl backend function](https://docs.cribl.io/apps/builder-guide/#backend-functions)
  for incremental training once trusted aggregate input and a supported
  way to share predictions with Search exist. Version model state by
  installation, dataset, filter revision and service. Bound cardinality,
  expiration, callback count and runtime. Keep raw spans, secrets and
  user identifiers out of model state. Treat app KV as member-writable.
  Check input integrity before allowing predictions to suppress alerts.
- Current [policies](config/policies.yml) allow saved-search creation,
  dataset reads, queries and exports. There is no direct job API grant.
  Verify private result visibility for each identity. Do not assume
  Search can read app KV.
  Validate the handoff and least privilege first. Keep one Search writer
  for alert transitions, run predictions without paging, track drift and
  provide a rollback switch.

### Follow-ups from the 14-case evaluation

| Priority | Evidence and next verification |
|---|---|
| P0 | [Environment discovery](FAILURE-SCENARIOS.md#environment-inventory) checks available flags, reviewed variants and inbound traffic. Still verify that each injected fault actually ran on the target deployment before scoring. Follow observed trace edges through a completed transaction. Distinguish incomplete transactions, missing traffic and unaffected concurrent versions. Add reviewed checks for newly observed fault paths and keep ordinary background errors running. |
| P0 | The harness separates repeated services and now requires a fresh signal, firing and incident evidence after activation. Verify that each attachment and fold points to the same firing ID. Check stale folds, active-to-active signal changes, resolution and repeated retries. |
| P0 | The harness now only matches a new conclusion and checks for a rising six-hour filtered trend and pod age before scoring the passive case. Validate supporting evidence, healthy and insufficient-evidence cases, multi-pod continuity and longer drifts. A keyword match or fitted slope cannot establish cause. |
| P0 | Keep exact column, service and direction checks. GC showed +62% p99 while Kafka showed −100%. The same chip cannot prove both increases. CPU and homepage flood passed their corrected reruns. Classify navigation and query timeouts separately. |
| P1 | Track queue delay and cost. The seven-day query took 153–165 seconds. A longer test deadline preserved assertions but did not improve customer latency. Benchmark incremental rollups and stale-result behavior. |

## Product gaps and delivery order

[Datadog](https://docs.datadoghq.com/getting_started/tracing/),
[Grafana Cloud](https://grafana.com/docs/grafana-cloud/observe-and-act/monitor-applications/application-observability/manual/)
and [Dynatrace](https://docs.dynatrace.com/latest/adopt/quickstart-guide)
provide useful comparisons across the operator journey. Features can require
separate products, plans or instrumentation. The ranking below reflects
APM user outcomes and dependencies. P1 is next after detection, P2 deepens
diagnosis and response, and P3 requires new telemetry or investment.

### P0 — Trust what the app reports

| Capability and reference | Current APM and next acceptance test |
|---|---|
| Anomaly detection. [Datadog seasonal alerts](https://docs.datadoghq.com/monitors/types/anomaly/), [Grafana forecast bounds](https://grafana.com/docs/grafana/latest/alerting/guides/alerting-on-forecasts/) and [Dynatrace service sensitivity](https://docs.dynatrace.com/latest/intelligence/adjust-sensitivity-anomaly-detection/adjust-sensitivity-services) | Debounce, rolling reference, service and operation latency, traffic drops and silence exist. Complete the change and replay work above before adding seasonality. |
| Missing data and attribution. [Grafana alert states](https://grafana.com/docs/grafana/latest/alerting/fundamentals/alert-rule-evaluation/nodata-and-error-states/) and [Dynatrace Problems](https://docs.dynatrace.com/latest/intelligence/introduction-problems-app) | [Incident grouping](src/api/queries.ts) and [manual incident actions](src/routes/IncidentPage.tsx) exist. Detect stale folds, tie attachments to the firing ID and reconcile late arrivals. A collector outage must show lost coverage without a flood of service incidents or false recoveries. |

### P1 — Make APM useful on the first on-call shift

1. **Guided setup and signal integration.** [Grafana instrumentation](https://grafana.com/docs/grafana-cloud/observe-and-act/monitor-applications/application-observability-kg/setup/instrumentation/)
   and [Dynatrace QuickStart](https://docs.dynatrace.com/latest/adopt/quickstart-guide)
   help operators connect the first source. [Configuration](src/routes/SettingsPage.tsx)
   has one dataset, provisioning, acceleration, backfill and diagnostics.
   Add trace, log and metric selectors, common OTel presets, field and unit
   validation, a sample preview and a first-trace walkthrough. Carry mappings
   through queries, metrics, provisioning and Investigator. Keep the existing
   dataset as fallback and make the alert event destination explicit. Test
   a fresh single-source install, split-source install, upgrade, missing
   optional signals and denied access. Measure time to the first verified
   trace and explain exactly which fields or permissions are missing.
2. **Reusable searches and handoff.** [Datadog facets and saved views](https://docs.datadoghq.com/tracing/trace_explorer/span_tags_attributes/)
   and [Grafana correlations](https://grafana.com/docs/grafana/latest/administration/correlations/)
   shorten repeated investigations. [Trace search](src/routes/SearchPage.tsx)
   already has URL filters, facets, raw predicates and Spotlight.
   Add named personal views, curated team presets, recent queries and
   permission-aware sharing. Preserve service, environment, version, filters
   and absolute incident time across Alerts → Services → Traces → Logs →
   Metrics and back. A second responder should open the same evidence
   without needing the sender's privileges or receiving sensitive query text.
   Server investigations now have direct links. Verify cross-member access
   with two accounts and evaluate read-only sharing for authorized APM
   responders in the workspace. Keep control of running sessions with the
   owner. Check dataset restrictions, revocation, retention and workspace
   isolation before expanding visibility across an organization.
3. **Starter dashboards before a general editor.** [Grafana variables](https://grafana.com/docs/grafana/latest/visualizations/dashboards/variables/)
   and [reusable panels](https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/manage-library-panels/)
   are the comparison. [Overview](src/routes/OverviewPage.tsx), [service detail](src/routes/ServiceDetailPage.tsx)
   and the [metric browser](src/routes/MetricsPage.tsx) are fixed views.
   Start with fleet, service and incident templates. Pin an existing view
   with service and range controls. Reuse Search results, cap concurrent
   queries and show the last successful refresh. Verify a shared dashboard
   stays usable when one source is slow, empty or denied.
4. **Connect owners and changes.** [Datadog Teams](https://docs.datadoghq.com/getting_started/teams/)
   and [deployment tracking](https://docs.datadoghq.com/tracing/services/deployment_tracking/)
   make the next action clearer. APM has service discovery, [dependency
   maps](src/routes/SystemArchPage.tsx) and [deploy preflight](src/api/agentPreflight.ts).
   Join service metadata to owner, on-call destination and runbook.
   Overlay deployment markers and before/after versions on service charts
   and incident timelines. Prove the responder can reach the right team
   from a real incident. Label temporal correlation as a hypothesis.

### P2 — Diagnose deeper and coordinate response

| Order | Reference and current scope | Missing outcome |
|---|---|---|
| 1 | [Datadog error grouping](https://docs.datadoghq.com/tracing/error_tracking/error_grouping/) and [regressions](https://docs.datadoghq.com/error_tracking/regression_detection/). APM [groups errors](src/routes/ErrorsPage.tsx) and drills into traces. | Group equivalent stack traces across changing IDs, track first and last seen, impacted versions and reappearance after a fix. Link a regression to representative traces and its owner. |
| 2 | [Datadog Trace View](https://docs.datadoghq.com/tracing/trace_explorer/trace_view/) and [database correlation](https://docs.datadoghq.com/database_monitoring/connect_dbm_and_apm/). APM has [waterfalls](src/routes/TraceView.tsx), [comparison](src/routes/ComparePage.tsx), operation metrics and trace logs. | Add missing-span warnings, overlap-safe self time, critical path, histograms and slow database fingerprints with redaction. Distinguish time in the app, queues, downstream services and databases on a labeled trace. |
| 3 | [Grafana notification policies](https://grafana.com/docs/grafana/latest/alerting/fundamentals/notifications/notification-policies/). Incidents have status, severity, notes and a timeline. | Add previewable rules, owner-based routing, maintenance, silences and deduplicated fire and recovery delivery through admin-managed Cribl targets. Test denied targets, delivery retries and audit history. |
| 4 | [Datadog SLO alerts](https://docs.datadoghq.com/monitors/types/slo/) and [Grafana Cloud SLO](https://grafana.com/docs/grafana-cloud/observe-and-act/alert-and-measure-reliability/slo/). Noise counts do not measure a reliability objective. | Define good and total requests, coverage, remaining budget and multi-window burn rates. Steady failures can spend a budget. Keep SLO alerts separately opt-in. |
| 5 | [Grafana Explore](https://grafana.com/docs/grafana/latest/visualizations/explore/logs-integration/) and [Dynatrace workload diagnosis](https://docs.dynatrace.com/docs/observe/infrastructure-observability/kubernetes-app/use-cases/troubleshoot-health-problems). APM offers [log search](src/routes/LogsPage.tsx), metric charts and per-instance views. | Add bounded live tail, exemplars and pivots to host, pod, restart and resource saturation evidence. Verify a pod restart and a downstream slowdown produce distinct explanations. |
| 6 | The [Investigator](src/routes/InvestigatePage.tsx) offers browser Copilot and manual server reports with evidence, gaps and confidence. | Evaluate abstention and attribution against real faults. Validate incident links and server permissions before automating investigations. |

### P3 — Expand coverage when the data supports it

- Start with telemetry volume, cardinality and estimated query cost per
  service. Use Cribl pipeline context to show where sampling, routing or
  redaction changes coverage. Require operator review before tuning ingestion.
- Consider [continuous profiling](https://docs.dynatrace.com/latest/observe/profiling)
  and [real user and synthetic monitoring](https://docs.datadoghq.com/real_user_monitoring/administer_and_extend_rum/correlate_with_other_telemetry/synthetics/)
  after identifying available sources, permissions, retention and privacy
  controls. Prefer an evidence link to an existing tool before building
  a new collector or replay system.

## Engineering priorities

The first engineering investment is **release confidence, automated
evaluations and framework upkeep**. Run this work alongside product delivery.
A defect that corrupts results, loses data or expands access blocks release
regardless of its category below.

| Order | Current position | Remaining work and exit criteria |
|---|---|---|
| P0.1 — Release evidence and evals | [CI](.github/workflows/ci.yml) builds and inspects a candidate, runs local browser checks, upgrades shared staging when credentials exist and checks the loaded frontend entry against the archive. [Dynatrace release validation](https://docs.dynatrace.com/latest/operate/quality-gates) is a useful model for evidence before promotion. | Make the replay controls and verification of actual fault exposure routine. Verify backend artifact identity on same-version skips. Retain version, artifact hash, scoped results, query durations and reasons for skipped checks. Test the same artifact on fresh install, upgrade, restricted role, rollback and uninstall. Distinguish skipped live checks from success. An isolated workspace remains unverified. |
| P0.2 — Shared dependencies | The official app toolkit, Capra and shared Search framework cover packaging, shell, state machine, settings, reconciliation and host test utilities. | Run upgrade diffs and contract tests for framework, Capra, Node and app tooling changes. Expand type checking to scripts, scenarios and Playwright. Retire local wrappers only after behavior, accessibility and both themes pass. Keep APM detection policy here. Recheck dependency alerts and lockfile integrity on every candidate. |
| P0.3 — Resilience and data integrity | Cancellation, batched reads, partial-result UI and error boundaries exist. | Add fake-clock tests for partial ingestion, stale caches, retries, timeouts, navigation and late responses. Define freshness per panel, keep the last good value labeled with its age, and surface failed jobs, queue time and export lag without exposing customer data. Never label unknown as healthy. |
| P1.1 — Install safety and permissions | Browser, CLI and backend share settings parsing. Lifecycle hooks and a read-only [ownership preview](src/api/searchOwnership.ts) exist. | Test interrupted handoff, configuration revision conflicts and schema migrations. Review acceleration and changes explicitly. Preserve edited searches and notification bindings. Narrow dataset and saved-search grants when SEARCH-17151 and SEARCH-17152 permit. Verify restricted users on fresh install and upgrade. |
| P1.2 — Performance and scale | Scheduled results and metric fast paths reduce scans. The seven-day scan has taken 153–165 seconds. | Budget jobs per page and per schedule, deduplicate in-flight queries, prioritize interactive work, measure queue and result age, and test incremental long-range rollups. Compare p95 page readiness, bytes scanned and worker contention before and after. Reproduce regex, lookup, export and wide-field issues against the installed version before assuming platform limits. |
| P2 — Investigation safety | The [ADE agent](docs/server-side-investigations.md) supports opt-in manual sessions with automatic approval of bounded Searches and resumable reports. Automatic triggers remain off. | Validate backend and member isolation, enforce dataset and job scope, test hostile input and review data egress before automating investigations. Keep incident retention and reconciliation independent of any model provider. |

## Roadmap audit

[The previous roadmap](https://github.com/criblio/apm/blob/9c62a5b7ddb013907afee0b930b915b04744911d/ROADMAP.md)
preserves dated milestones and the full July review. Keep this file focused
on remaining decisions.

- **Remove from the active queue.** The July RG.1–7 fixes landed. Immutable
  event commits and retry suppression, KQL guards, artifact checks, route
  recovery, service p95 and silence, facets, Spotlight and shared settings
  are in code. Continue testing them. Remove release diaries, predicted
  score improvements and the retired GoatTown architecture.
- **Keep as partial.** RG.8–19 and the earlier P2.3 and P4.1–5 have shipped
  components. A green smoke test alone cannot establish full resilience,
  tenant safety or diagnostic accuracy. Keep the missing acceptance checks
  above. P0 detection is a candidate until validated against real faults.
- **Reorder.** The former P0/P1 datasets and mappings stay together in
  guided setup. Move saved searches, dashboards, ownership and integrations
  up from breadth work. Keep service-specific correctness ahead of
  customization and telemetry expansion. Preserve low-volume mode as opt-in.
- **Working agreement.** Use documented Cribl Search primitives for queries,
  events and notifications. See [development](docs/development.md), [the Search
  playbook](docs/cribl-app-skill/skill.md), [failure scenarios](FAILURE-SCENARIOS.md)
  and [the project instructions](AGENTS.md).
