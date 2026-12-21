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

## Consequences

This is a trusted-workspace pilot. App-wide grants and shared KV prevent
treating the selector as a tenant security boundary. Require a separate
access decision before expanding the pilot. Keep application names and
source IDs free of secrets. Retain the ability to roll back to 0.22.13
without reversing a destructive migration.

Rejected alternatives include changing the global dataset on every switch,
copying every schedule on registration and using mutable display names as IDs.
They risk shared-state corruption, unnecessary search load or broken links.
