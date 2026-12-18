# Cribl APM roadmap

Reviewed December 18, 2026 for v0.22.0. Our primary user is an on-call
engineer trying to identify the affected service and explain a change.
We have exercised two applications. The next test is whether an operator
unfamiliar with this project can set up a third, trust the results and
hand the evidence to a colleague.

**Next product investment — guided onboarding.** Run a backend cost and
release-confidence track alongside it. Treat false recoveries, missing
alerts, unauthorized access and data loss as release blockers. Keep current
UI responsiveness as a regression check.

## What has landed

| Capability | Evidence and remaining boundary |
|---|---|
| Change-based alerting | [Matched windows and pinned error references](src/api/errorBaseline.ts) distinguish steady errors from deterioration. The [backend cutover](docs/sessions/2026-12-18-alert-authority.md) matched 187 service decisions and produced one fire, one incident attachment and one resolution. Existing installs keep their writer until an operator transfers authority. The comparison endpoint is diagnostic. |
| Event storage and recovery | [First-run setup](docs/development.md#first-install) creates or verifies `apm_events` on the metrics engine. Spans and logs can remain in Lake. [Staging](docs/sessions/2026-12-18-event-migration.md) verified 153,392 historical rows and 21 rebuilt memberships. Existing installations require a reviewed migration. |
| Investigator and service diagnosis | [Paired trials](docs/sessions/2026-12-18-overnight-parity.md) covered 13 cases in both Copilot and Server, including metric attempts, p95 values and traces. These checks do not establish equal causal accuracy. Server sessions remain manual. Services, Metrics and the 3D Service Map have [browser and fault coverage](FAILURE-SCENARIOS.md). |
| Safer operation | Ownership preview and [guarded transfers](docs/development.md#review-saved-search-ownership), [Lake metric verification](docs/sessions/2026-12-18-lake-metrics.md), backend readiness checks and packaged releases are in place. The [search audit](docs/sessions/2026-12-18-search-load.md) is repeatable with `npm run search:load`. |

## P0 — Adoption blockers and operational trust

### 1. Get to a real trace without a developer

The installer should be able to tell what access is required, what will
run continuously and what success looks like before changing the workspace.

1. **Check inputs with a bounded preview.** Select a source, sample recent
   spans and show one service, request count, trace and age of the newest
   data. Validate service identity, span kind, time units, duration, trace
   and parent IDs. Distinguish missing permissions, no recent traffic,
   unsupported schema and an unavailable engine. Explain the effect of
   missing logs, optional session IDs or infrastructure labels.
2. **Review the plan.** List reads, writes, grants, scheduled starts/day,
   event retention and the owners of existing searches. Explain the
   difference between telemetry, metrics and APM history. Show what can
   work before provisioning. Require explicit choices for migrations and
   never silently replace a private search.
3. **Verify progress after Apply.** Show the most recent success for
   ingestion, queries, metric export, evaluator, incident fold and
   notifications. Offer a specific recovery action for each failure.
   The checklist must survive a reload, reuse existing storage and never
   restart an ambiguous write. Keep evidence visible as baselines warm up.
4. **Finish with a useful investigation.** Open an observed service, follow
   a request to its trace and dependencies, and copy a time-pinned link.
   Offer a safe synthetic demonstration only on request. No live fault or
   permanent demo event should be required for setup.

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
- **Verify Lake compatibility.** Integrate and retest the [Lake v2 peer fix](https://github.com/criblio/apm/pull/259)
  against the current stack. Check database edges, messaging metrics and
  all affected scheduled queries on both storage paths. Add split trace,
  log and metric source mapping after the single-source walkthrough works.
  Reuse OTel semantic roles in provisioning, panels and Investigator.
- **Separate application health from pipeline health.** A missing or stale
  measurement is unknown. Preserve the last trustworthy state and show
  its age. Exercise delayed jobs, permissions loss, partial ingestion,
  restarts and collector outages. A fleet-wide signal loss must not page
  every service or falsely clear active incidents.

### 3. Keep the alert signal credible

A service steady at 8% errors should remain visible without a new page.
A sustained jump to 15% at adequate volume should open one episode.
Track reference age, sample size, change, threshold, reason and recovery.
Keep two bad evaluations to fire and three good to clear as regression
controls. Record a separate objective violation when a steady rate breaks
an explicitly configured SLO.

- Reconcile raw inbound RED metrics, filtered alert observations and
  propagated errors for the same operation and absolute window. Show the
  denominator and entry point. Preserve the baseline during long faults.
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

1. **Bound unattended load.** The [35-search inventory](docs/sessions/2026-12-18-search-load.md)
   projects 7,926 scheduled starts/day at staging settings, plus backend
   jobs. Benchmark the edge join and combining six percentile emitters
   into two. Verify external consumers before retiring unused caches.
   Expose optional messaging and diagnostic profiles with clear fallback
   behavior. Keep error references, incident inputs and alert cadence intact.
   Measure at least 24 hours per workload before committing savings.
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
