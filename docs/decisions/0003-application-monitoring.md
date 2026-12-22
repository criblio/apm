# ADR 0003 · Independent monitoring

December 22, 2026. Extends [ADR 0001](0001-application-identity.md).
Pilot decision for direct datasets on the untagged 0.23.x line.

## Context

Two applications may emit the same service, operation, span and incident
IDs. Existing installations rely on fixed search names, a shared metric
engine, application KV and an optional backend writer. A second application
must never adopt those resources, even after a failed read or stale link.

## Decision

Keep primary names, grants, URLs, schedules and writer authority unchanged.
Enable setup separately for each registered dataset. Require explicit
confirmation before reserving monitoring and before creating resources.
Opening an application cannot create or repair schedules.

Use a stable application ID to scope the route, settings key, saved-search
prefix, lookup and metric suffixes and event dataset. Resolve and verify the
registration before mounting a monitored page. Cross-application links use
a new document to isolate in-memory caches and asynchronous continuations.
Within one application use the existing router and data clients.

Use the normal Search writer for additional installations. The installed
backend writer requires a separately verified ownership transfer and
remains confined to its existing authority. Do not dispatch a backend
writer from the registry or start an ARE agent automatically. Preserve
the ability to see and manage bindings by exact saved-search ID.

Only show metrics whose application is known. Native workspace series
without a service-to-application mapping are ambiguous. Reject unscoped
evidence. Treat server sessions as private and require proof of scope before
opening them. No access grant can be inferred from the application ID.

## Binding and compatibility

The first monitoring reservation writes registry version 2 and marks just
that record with `monitoring: true`. Older preview-only registries remain
readable. Verify the primary binding, monitored registration and source
metadata before mounting a scoped page. Recheck the registration on
subsequent settings reads. A change of source replaces the registration
with a fresh ID after the reviewed searches have been removed. A previously
shared URL cannot select the replacement. APM leaves the old settings,
metrics, lookups and event dataset in their underlying stores. Operators
must review retention and any physical cleanup separately.

For a generated ID `app-<hex>`, use `applications/app-<hex>/settings`,
saved search IDs beginning with `apm_<hex>__`, and the suffix `_a<hex>`
on derived names, including `apm_events_a<hex>`. The CLI and background
runtime always resolve primary names. No URL can select a backend writer.
A preview and a reservation both cost zero scheduled starts. Limit new
reservations to nine alongside the primary for this pilot. This is a
provisional product limit pending measurements, not a capacity guarantee.
Keep optional broker schedules off by default for additional applications.
Only the primary needs the backend comparison projection.

## Investigation history after a reset

As of 0.23.5, use the registration ID for an additional application and
the registry's `primary-r<hex>` identity after an installed source reset.
Require the same dataset and identity on every question in a session.
Only the original primary accepts messages without an application ID.
This also excludes unmarked sessions started after an earlier reset.
Reusing a dataset name cannot establish continuity.

Reject model-selected `$vt_results` reads, lookups outside the approved
scope and metric selectors for other generations. Dashboard code can
still read scheduled results by exact job name. The installed agent's
permissions remain broader than the evidence APM accepts.

## Operational consequences

Review workload before enabling monitoring. Regenerate a source under a
new identity after an irreversible start-over. Old links must never expose
the replacement. Keep alert evaluation, incident writes, approvals and
notifications local to the reviewed scope. Test at 1, 2 and 10 applications
and record modeled and observed costs separately. Limit this to trusted
operators pending the access and concurrency work in ADR 0001.
