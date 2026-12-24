# Cribl APM roadmap

Reviewed December 22, 2026 for the v0.24.0 pilot. Our primary user is an on-call
engineer trying to identify the affected service and explain a change.
We have exercised two applications. The next test is whether an operator
unfamiliar with this project can set up a third, trust the results and
hand the evidence to a colleague.

**Next product investment — multiple applications in one APM installation.** Run a backend cost and
release-confidence track alongside it. Treat false recoveries, missing
alerts, unauthorized access and data loss as release blockers. Keep current
UI responsiveness as a regression check.

## 0.30.0 — Application-aware APM

**v0.24.0 is a pilot for trusted workspaces.** It covers direct OTel datasets
and leaves 0.23.x untagged. Use one operator for changes. Application
selection does not restrict permissions. Reserve **v0.30.0** for the
complete, tested feature.
The [session plan](docs/sessions/2026-12-21-application-foundation.md) links
the decisions and test cases. [Direct source checks and same-name
replay](docs/sessions/2026-12-22-direct-application-validation.md) passed
separately. The [episode replay](docs/sessions/2026-12-22-application-alert-replay.md)
matched 187 historical decisions and rejected a misplaced attachment in
simulation. The [live pair](docs/sessions/2026-12-22-live-application-isolation.md)
isolated a payment fault and verified delivery to System Messages. The
control used synthetic traffic, eight schedules and a browser-only
registration. A concurrent lookup export failed and the next run recovered.
The original replay flagged a missing post-resolution primary cycle.
After the timer correction, [the full-hour rerun](docs/sessions/2026-12-22-live-application-isolation.md#repeat-on-installed-0236)
matched all 12 payment cycles in each application and all 204 primary
decisions. Only the affected application fired and linked a payment incident.
All 192 comparable jobs completed. One lookup briefly reflected an older
fire because its export finished before the current fold. Check lookup
freshness as well as job completion.

**Next, verify two complete operator-installed monitors**, including
independent metric exports, cold restart, source access changes and lookup
reliability under load. Check ten-monitor capacity before expanding the
pilot. At default cadence the two-plan peak is now 32 starts in one minute.
Keep the existing phase numbers for traceability.

| Order | Work | Exit test |
|---|---|---|
| 1 · In the pilot | [Application registry, upgrade, switcher and routing](docs/decisions/0001-application-identity.md). Each monitored application uses one direct OTel dataset. Existing Dataset Views support preview only. | Existing installation opens without rewriting any resource. Add a second source, switch in independent tabs, follow a bookmark and recover from an unknown ID or denied read. Preview cannot use the installed application's monitors. |
| 2 · Direct dataset pilot | [Opt-in monitoring and workload review](docs/sessions/2026-12-22-application-monitoring.md). Extend the [isolation pilot](docs/decisions/0003-application-monitoring.md) to two fully monitored applications in one installation. Scope searches, caches, derived metrics, event history, incident actions, policies, notifications and both Investigators. | Two applications share a service name. Only the injected one fires, groups and recovers. No leakage across refresh, restart or simultaneous evaluations. Compare 1, 2 and 10 applications against the single-app cost and latency baseline. |
| 5 · Direct signals | Support partial instrumentation where existing OTel fields or native metric labels identify the application and service. | Show measured coverage and gaps for logs, native metrics and spans. Exclude ambiguous series. Avoid fabricated spans, topology and false zeroes. Validate the agreed portfolio experience. |
| 6 · Release validation | Validate source drift, access boundaries, scale and operations for direct datasets. | Pass the complete gate below and document measured limits, rollback and recovery. |

**0.30.0 release gate.** Complete the active work above. Test a clean install and an
upgrade preserving IDs, ownership, notification bindings, history and active
alerts. Run the isolation, permission, performance, failure and recovery
matrix, the backend alert and client/server Investigator evaluations and
the operator walkthrough below. Record results on both demo generations
and an independent application with OTel data in a direct dataset. Resolve material regressions
and outstanding access decisions before tagging. A simulated pass alone
does not establish live compatibility.

### On-demand pilot · Map existing telemetry to applications

The [mapping workflow](docs/sessions/2026-12-23-map-telemetry.md) supports
manually reviewed fields, optional ARE suggestions, two-window checks,
new private views and explicit signal links. The service directory groups
available signals within an application and supports structured log measurements
and host utilization by confirmed identity. [Data sources](docs/sessions/2026-12-24-application-sources.md)
adds inspection, testing, revision history, restore and unlink. Mapped
metrics and incoming spans can use existing APM pages. Monitored services
can pass additional aggregate observations into either Investigator.
Keep monitored sources unchanged. In the [December 23 test](docs/sessions/2026-12-23-mapping-feasibility.md)
the engine log view worked and the v1 OTel dataset was rejected. Only 230
of 2,520 events had program candidates. None identified an instrumented
service by name alone.

Next validate real metric and span views on compatible sources, surface
unassigned infrastructure and namespace collisions, and measure full trace
drill-down and workload coverage. Test hidden definitions, restricted readers,
schedule identities, time bounds and cost before scheduled reads. Keep
phases 3 and 4 and the mapping-dependent parts of phases 5 and 6 outside
the v0.30.0 gate. See [ADR 0002](docs/decisions/0002-telemetry-mapping.md).

## What has landed

| Capability | Evidence and remaining boundary |
|---|---|
| Guided setup | [v0.22.13](docs/sessions/2026-12-20-guided-onboarding.md) separates first run from Configuration. Backfill is optional. [Changing the installed source](docs/sessions/2026-12-20-start-over.md) still requires an explicit, irreversible reset. Switching applications must never trigger it. |
| Change-based alerting | [Matched windows and pinned error references](src/api/errorBaseline.ts) distinguish steady errors from deterioration. The [backend cutover](docs/sessions/2026-12-18-alert-authority.md) matched 187 service decisions and produced one fire, one incident attachment and one resolution. Existing installs keep their writer until an operator transfers authority. The comparison endpoint is diagnostic. |
| Event storage and recovery | [First-run setup](docs/development.md#first-install) creates or verifies `apm_events` on the metrics engine. Spans and logs can remain in Lake. [Staging](docs/sessions/2026-12-18-event-migration.md) verified 153,392 historical rows and 21 rebuilt memberships. Existing installations require a reviewed migration. |
| Investigator and service diagnosis | [Paired trials](docs/sessions/2026-12-18-overnight-parity.md) covered 13 cases in both Copilot and Server, including metric attempts, p95 values and traces. These checks do not establish equal causal accuracy. Server sessions remain manual. Services, Metrics and the 3D Service Map have [browser and fault coverage](FAILURE-SCENARIOS.md). |
| Safer operation | Ownership preview and [guarded transfers](docs/development.md#review-saved-search-ownership), [Lake metric verification](docs/sessions/2026-12-18-lake-metrics.md), backend readiness checks and packaged releases are in place. The [search audit](docs/sessions/2026-12-18-search-load.md) is repeatable with `npm run search:load`. |

## P0 — Adoption blockers and operational trust

### 1. Get to a real trace without a developer

[First-run setup](docs/development.md#first-install) guides new installations
through telemetry, event storage and scheduled searches. A stalled inventory
check can be retried immediately. Acceleration and backfill are optional.
[Trace preview](docs/sessions/2026-12-19-guided-setup.md) includes a local
example, draft-source sampling and a time-pinned link for authorized responders. [Setup verification](docs/sessions/2026-12-19-setup-verification.md)
shows the planned volume, visible owners and notification bindings, latest
jobs, request samples, alert commits and incident memberships. An operator
can check these without creating a failure or demo events.

1. **Observe an unfamiliar operator** on a third independent application.
   Measure time to first trace and where they get stuck. Test handoff to
   a second responder and recovery from a partial install and access denial.
2. **Verify a team destination.** The [staging exercise](docs/sessions/2026-12-22-live-application-isolation.md)
   confirmed one internal System Messages receipt. Check an operator-approved
   external destination for one receipt per fire, correct routing and no
   duplicates on retry. Keep setup free of test sends.
3. **Exercise real restricted roles.** Repeat the installer and responder
   fixtures in a separate pilot with private searches and revoked grants.

Proposed acceptance target for a workspace with data already flowing is a
first verified trace in under five minutes and a clear ready or blocked
status within two expected cycles. Measure each step and the point of
abandonment without recording queries, prompts or telemetry. Run the same
guide with a new operator on a third independent application. Include a
non-default dataset, sparse traffic, a denied role, an interrupted install,
an upgrade and a restricted responder. Use both supported demo generations
as regression fixtures alongside the new application.

### 2. Make it safe to share and operate

- **Access is the main barrier to a wider rollout.** Current app-wide grants
  can expose unrelated datasets, create saved searches, submit jobs and
  export events or overwrite lookups. Keep pilots to trusted operators.
  Test installer versus responder permissions, private searches, Strict
  mode, grant revocation and uninstall. Track narrower capabilities in
  SEARCH-17151 and SEARCH-17152. Show the exact denied action and who can
  resolve it. Changing the dataset selector cannot restrict access.
- **Verify Lake compatibility.** Recheck the integrated [Lake v2 peer fix](https://github.com/criblio/apm/pull/259)
  on an upgraded Lake installation. Verify database edges, messaging
  metrics and all affected scheduled queries on both storage paths. Use
  this evidence for the direct-signal checks in phase 5.
  Reuse OTel semantic roles in provisioning, panels and Investigator.
- **Separate application health from pipeline health.** A missing or stale
  measurement is unknown. Preserve the last trustworthy state and show
  its age. Exercise delayed jobs, permissions loss, partial ingestion,
  restarts and collector outages. A fleet-wide signal loss must not page
  every service or falsely clear active incidents.

### 3. Keep the alert signal credible

[Earlier access to complete backend decisions](docs/sessions/2026-12-19-alert-freshness.md)
shortens the wait in APM. The [early evaluation option](docs/development.md#start-five-minute-alert-evaluation-earlier)
moves the five-minute measurement forward when the inputs are ready.
Measure fault onset, decision, visibility,
notification delivery and recovery separately. Verify late inputs and
publication timing on a ten-minute schedule before tightening that path.

A service steady at 8% errors should remain visible without a new page.
A sustained jump to 15% at adequate volume should open one episode.
Track reference age, sample size, change, threshold, reason and recovery.
Keep two bad evaluations to fire and three good to clear as regression
controls. Record a separate objective violation when a steady rate breaks
an explicitly configured SLO.

- Reconcile raw inbound RED metrics, filtered alert observations and
  propagated errors for the same operation and absolute window. Show the
  denominator and entry point. The [paired outage](docs/sessions/2026-12-22-live-application-isolation.md)
  caught 15 failures in the wrong Investigator window. Keep the minute
  boundary test and quantify late ingestion before changing emitters.
  Preserve the baseline during long faults.
  Validate operation-level alerts, abrupt version changes, regional
  failures, a new error class hidden by stable totals, latency tails and
  low-volume services. A p95 policy missed a known p99-only slowdown.
- Expand [replay](eval/replay.ts) across constant noise, changing load,
  intermittent data, repeated faults, concurrent workers and retries.
  Track false pages per service-day, recall, duplicates, time to detect and
  recover. Require independent evidence of fault exposure before scoring.
  Match every incident attachment to the exact firing ID. Keep unresolved
  membership gaps and insufficient evidence visible.
- Compare seasonal and trend models offline against the current policy.
  Use a time-ordered holdout with real traffic cycles and missing bins.
  Run promising candidates without paging. Promote only if precision
  improves without material loss of recall or detection speed. Preserve
  the existing evaluator as a rollback option.

## Engineering priorities alongside onboarding

1. **Validate lower-cost schedules.** New five-minute plans range from
   5,334 to 6,486 starts/day with metric emission enabled. Existing groups
   stay installed. [Edge call exports](docs/sessions/2026-12-19-edge-counters.md)
   now use a verified conditional count. Compare new and old job costs
   separately and run `npm run search:edges` on both workloads.
   [Grouped latency schedules](docs/development.md#group-latency-schedules)
   reduce six schedules to two. Verify selective repair and high-cardinality
   workloads on a second engine. Keep the two edge writers separate until
   one pass can preserve both count and latency semantics.
   Collect 24-hour CPU, export volume, drops and start delay on both
   workloads. Confirm external readers before retiring an existing cache.
   Require no change in alert or incident decisions.
2. **Make installation and recovery repeatable.** Run clean install,
   upgrade, rollback, lost-response and uninstall checks with the same
   artifact. Verify backend identity on same-version skips, binding
   changes, cold state, private access and late data. Record which
   tests actually ran, artifact hash, engine and query timings. A skipped
   live test cannot count as a pass.
3. **Maintain the shared platform.** Keep the official toolkit, Capra,
   Node, workflow actions and shared framework current. Validate the
   lockfile, permissions, script types, keyboard behavior and both themes.
   Reuse tested framework components. Keep APM alert semantics in this repo.

## Product follow-through

| Priority | Outcome | First acceptance check |
|---|---|---|
| P1 | Route actionable incidents to a team | Map services to owners, show recent changes and preview a rule against an admin-managed Cribl target. Deliver one fire and one recovery with retry suppression, maintenance windows, silencing and an audit trail. |
| P1 | Make the second investigation easier | Save personal trace searches and team presets. Preserve environment, filters and absolute time across alerts, traces, logs and metrics. Check links with a second account. Private agent sessions and control stay with their owner. |
| P1 | Provide starter dashboards | Fleet, service and incident templates reuse existing queries. Pin a filtered view, show data age and make one unavailable source explicit. Defer a general editor until templates are used. |
| P2 | Explain impact and cause | Correlate releases, versions, workloads, host pressure and pod restarts. Add exemplars, bounded log tail and service objectives with multi-window burn alerts. Test true causes and appropriate abstention before automatic investigations. |
| P3 | Expand signal coverage | Evaluate profiling, real-user monitoring, synthetic monitoring and pipeline sampling visibility against actual customer sources, permissions, privacy constraints and cost. |

## Product references

The [earlier roadmap](https://github.com/criblio/apm/blob/9f7264a5e24b5f2e19236c535cfe6d3e10b1cdf3/ROADMAP.md)
keeps the broader competitive review and experiments. For onboarding,
compare [Datadog tracing](https://docs.datadoghq.com/getting_started/tracing/),
[Grafana application setup](https://grafana.com/docs/grafana-cloud/observe-and-act/monitor-applications/application-observability-kg/setup/instrumentation/)
and [Dynatrace QuickStart](https://docs.dynatrace.com/latest/adopt/quickstart-guide).
Evaluate whether a new operator can connect, diagnose and share safely
without needing project-specific knowledge.
