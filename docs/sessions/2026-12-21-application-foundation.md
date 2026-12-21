# From a single dataset to applications

On December 21 the operator accepted the dedicated setup guide. We merged
[#275](https://github.com/criblio/apm/pull/275) into
[#274](https://github.com/criblio/apm/pull/274) and published
[v0.22.13](https://github.com/criblio/apm/releases/tag/v0.22.13).
All 49 files in the signed release package matched the tested candidate.
The release introduced no additional grants.

## Product agreement

Develop on 0.23.0 and reserve v0.30.0 for the complete, tested initiative.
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
