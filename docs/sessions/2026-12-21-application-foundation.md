# From a single dataset to applications

On December 21 the operator accepted the dedicated setup guide. We merged
[#275](https://github.com/criblio/apm/pull/275) into
[#274](https://github.com/criblio/apm/pull/274) and published
[v0.22.13](https://github.com/criblio/apm/releases/tag/v0.22.13).
All 49 files in the signed release package matched the tested candidate.
The release introduced no additional grants.

## Product agreement

Keep the 0.23.x development builds untagged. On December 22 the operator
approved a [trusted-workspace pilot](2026-12-22-live-application-isolation.md#repeat-on-installed-0236)
as v0.24.0. Reserve v0.30.0 for the complete, tested direct-dataset experience. On December 22 we
[deferred read-time transformation](2026-12-22-dataset-views.md#december-22-scope-decision).
The [roadmap](../../ROADMAP.md) owns the sequence and release gate.
The first deliverable is a registry, non-destructive adoption of the
existing installation, a switcher and application-aware links.

- [ADR 0001](../decisions/0001-application-identity.md) records the phase 1 boundary.
- [ADR 0002](../decisions/0002-telemetry-mapping.md) proposes a mapping workflow for later review.

The current working assumptions are a trusted workspace, one application
in focus per tab and direct OTel sources first. The portfolio, cross-app
dependencies, team access boundaries and priority for logs-only onboarding
remain open product decisions.

## Investigation

The browser, CLI and backend consume the shared source. Searches use fixed
IDs, the evaluator selects a single installed policy, and native metrics
are discoverable across the workspace. Replacing a global source in memory
would mix unrelated RED data and history. Each new application must earn
its monitoring capabilities through independently verified bindings.

The Leader REST catalog documented Dataset View create, list and item reads.
A one-item metadata request returned an empty page. No view was created.
View queries have restrictions on input types and operators. Prove a real
view with the current span attribute expressions before claiming parity.

## Phase 1 test plan

Use two datasets containing the same service name and different trace IDs.
Open a legacy bookmark and preserve the monitored installation. Register
another source, cancel and repeat, rename it and reload the same link.
Check concurrent tabs, stale edits, unreadable KV, denied Search, invalid
IDs, delayed responses and back navigation. Confirm no scheduled data,
metrics, alert writes or agent sessions bleed into preview. Exercise both
themes, compact navigation and keyboard input.

## Phase 1 implementation · December 22 UTC

The 0.23.0 candidate exposes **Applications → Manage applications**.
The first row reflects the existing installation. The shared registry is
created only when an operator confirms a registration or rename. Selecting
an application changes the route in the current tab. A copied application
link contains its stable ID. It carries no query, trace or telemetry.

![The installed application and two synthetic previews](screenshots/2026-12-21-application-foundation/applications.png)

The preview checks access to a single dataset or view. The operator can
sample up to 100 spans from the last 15 or 60 minutes, choose a service
by namespace and name, then request up to 100 spans in a three-minute
trace window. No service catalog, metric, incident or Investigator panel
from the installed application appears in a preview. Existing links retain
their original meaning.

![Application menu and trace from a simulated source](screenshots/2026-12-21-application-foundation/switch.png)

### Evidence and limits

- Local verification passed 932 unit tests and 134 Chromium tests. Lint,
  type checking, static security checks and inspection of the 49-file
  `apm-0.23.0.tgz` package passed.
- The new [browser tests](../../tests/local/applications.spec.ts) use simulated
  Search and KV responses. They exercise two tabs with the same service
  name, distinct trace IDs, copied links, rename, a lost write response,
  stale edits, corrupt storage, denied access and browser history. A
  narrow-screen switch cancels only the abandoned preview job.
- The namespace test checks a matching span ID under a different service
  namespace. The wrong match is rejected. The Investigator's fixed trace
  template stays unchanged.
- The staging dry run reported all 35 searches unchanged and acceleration
  current. App and agent policies are unchanged. APM has no new schedules.
- Simulated previews do not establish production support for Dataset Views.
  Phase 2 must isolate the scheduled paths. If mapping resumes, test real
  views before a mapper can create one. Keep the pilot in a trusted workspace
  with one registry editor at a time. Keep 0.23.x untagged.

## Management follow-up · 0.23.1

Use untagged 0.23.x patches for staging. The deployer skips equal versions.
Clicking a name now edits that application. The separate Open action and
switcher navigate. Browse both source collections with offset and limit,
keeping only IDs in the UI. A source replacement retires the old identity.
The installed application uses the reviewed start-over flow. A preview has
no scheduled history and needs only a reviewed registry replacement.

![Browsing synthetic Dataset Views](screenshots/2026-12-21-application-foundation/view-browser.png)
