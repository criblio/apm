# ADR 0001 · Application identity and isolation

Accepted for phase 1 on December 21, 2026. See the [roadmap](../../ROADMAP.md).

## Context

APM 0.22.13 has one shared source in `settings/app`. Changing it retires
searches and starts a new history. A responder visiting another application
must never invoke that operation. Service names can overlap across sources.

## Decision

An application has a stable ID, a display name and one primary Search dataset
or Dataset View. Use the ID for routing and resource ownership. Renaming an
application does not change its identity. A source ID or service name from a
URL cannot select arbitrary data. Resolve links through the registry first.

Expose the installation's existing binding as the first application on read.
Keep its current Search IDs, event destination, metrics, owner, schedule
and writer. Keep old URLs pointing to this application. Never create or
rewrite resources during hydration. Keep additional registrations in
versioned app KV outside `settings/app`. Only save after explicit review,
checking for stale settings and verifying the result. Missing, denied and
malformed reads have different meanings. Never repair a failed read by
saving defaults.

The current route is the tab's selection. Switching requires no shared
preference write. A bookmarked application takes precedence over any future
personal preference. Unknown or unavailable applications stop at a recovery
screen. Scope service identity by application and OTel namespace and name.

Until each scheduled and cached path can be scoped, additional applications
support explicit, bounded telemetry previews only. Never fall back to another
application's scheduled data. Leave the installed writer running. Switching
must neither provision nor enable a second writer.

## Implementation on 0.23.0

`applications/registry` in app KV holds version 1 and an array of records
with `id`, `name`, `kind` and `dataset`. A preview has an opaque
`app-<uuid without hyphens>` ID. The installed application is derived on
read as `primary`. A confirmed start-over issues an event storage suffix.
Include that suffix in the new installed ID so old application links expire.
Honor an installed display name only when both ID and dataset match the
live binding. Legacy unscoped routes always use the installed application.

Use one registry snapshot per edit. Recheck the installed binding and
registry immediately before PUT, then verify the result with a single GET
even if the write response was lost. The KV interface has no atomic
compare-and-swap. Serialize edits operationally during the pilot. A
simultaneous write between the check and save can still replace an edit.
Resolve concurrent editing before broader rollout.

Read dataset or view metadata on registration and when opening a preview.
Accept the view ID even when Search withholds the underlying query. Use
only the selected source for bounded previews and group service samples by
namespace and name inside that selection. No new access grants are needed
for this pilot. A user without permission to read a view receives an error.
[ADR 0002](0002-telemetry-mapping.md) adds definition checks for links
published through Map telemetry and separate per-application signal keys.

## Application changes on 0.23.1

Choose an application name to edit settings. A separate Open action or
the switcher changes the selected application. Both source types support
paginated browsing and manual ID entry. A rename preserves identity.
Replacing a preview requires explicit confirmation, retires its ID and
issues a new one. Replacing a monitored source uses the existing
start-over review, including named deletions and notification checks.
Keep old event datasets subject to their retention policies. Never reuse
old history on a later setup, even if the operator returns to that source.

## Monitoring on 0.23.2

[ADR 0003](0003-application-monitoring.md) extends the preview-only decision
for explicitly enabled direct datasets. A version 2 registry can protect a
monitored registration. Earlier preview builds reject that version. An app
rollback leaves any separately provisioned Search schedules running.

## Consequences

This is a trusted-workspace pilot. App-wide grants and shared KV prevent
treating the selector as a tenant security boundary. Require a separate
access decision before expanding the pilot. Keep application names and
source IDs free of secrets. Retain the ability to roll back to 0.22.13
without reversing a destructive migration.

Rejected alternatives include changing the global dataset on every switch,
copying every schedule on registration and using mutable display names as IDs.
They risk shared-state corruption, unnecessary search load or broken links.
