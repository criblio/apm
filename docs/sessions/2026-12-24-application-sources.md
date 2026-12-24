# Inspect and edit application data sources

December 24, 2026 · 0.24.4 · [Decision record](../decisions/0002-telemetry-mapping.md)

The original mapping flow made a new private Dataset View and sent the
operator into its results. It lacked an editor for the saved mapping.
Separate managing the definition from exploring the telemetry.

## Operator walkthrough

1. In **Applications**, choose **Data sources** on an application. You can
   also open the application name, then **Data sources**. Choose a view
   name or **Manage**. **Explore** opens its data.
2. Check the source, filters, service assignment, measurements and units.
   Expand **Generated KQL** for the exact definition. **Test mapping** runs
   two aggregate searches on the view. The ten-minute interval ends four
   minutes before the current minute. The five-minute check must agree
   with the second half. Missing events in either half prevent verification.
3. **Edit mapping → Inspect fields** takes a new sample of up to 200
   events. Review the old choices against those fields. Use a longer
   interval if a field is absent. **Remap from scratch** starts fresh.
   ARE suggestions are optional and require an explicit request.
4. **Preview mapping** checks coverage. Review the proposed service names
   and exclusions. Choose an unused ID, then **Create private view**.
   This creates a Search resource. Closing the editor now leaves it in
   Search without switching the application.
5. Check the destination under **Review link**. **Confirm replacement**
   switches the active revision for everyone. Share access to the new
   definition separately in Search. Existing links to the inactive version
   stop opening. Alert history and the monitored dataset stay in place.
6. To roll back, select an older revision, inspect or test it, then choose
   **Restore revision** and confirm. **Unlink source** removes the active
   reference after confirmation. Both operations retain the private views.
   Neither deletes data. An unlinked source can be restored.

![Data sources and mapping details with synthetic values](screenshots/2026-12-24-application-sources/sources.png)

## Reuse by capability

| Evidence | APM functionality | Boundary |
| --- | --- | --- |
| Logs | Logs and Errors pages, log volume and severity overview, recorded rate and duration when available | Log errors do not establish the fraction of failed requests. |
| Numeric events | Metrics explorer, service filter, charts and grouping | Display observed values and units. No guessed counter rates or fallback to the engine catalog. |
| Spans | Overview, Services table under Request health, Service Map, trace preview | Requests use incoming server spans. Both sides of a dependency must come from the same view. Trace inspection still uses the bounded preview. |
| Multiple signals | Explore services, compare by exact service name, inspect host context when identified | Up to eight sources per comparison. Counts stay separate when coverage overlaps. |
| Monitored service with links | Additional telemetry, Compare linked evidence, Investigate with linked evidence | Sends a bounded selection of aggregate observations to the chosen Investigator. Tool calls stay on the monitored dataset. |

The monitored Overview, Services and service detail pages look up links
in app KV. Opening them does not query the linked views. Comparison is
explicit. Neither Investigator starts automatically. A standalone preview
has no monitored dataset for follow-up tool calls. Mapped views do not
supply alerts, topology placement, incidents or scheduled metric exports.

## Storage and access

The shared key remains `applications/<id>/signals`. A version 1 record
opens as one active revision per link. The first replacement or unlink
writes version 2, with an active index or null and ordered revisions.
Each reference records a view ID, signal type and SHA-256 query digest.
Older clients cannot interpret a version 2 record. Restore a revision in
the current UI rather than downgrading the app to recover a mapping.

Field paths, filter values and generated queries stay in the Search
definition. The editor requires definition access, no fixed time window,
a matching fingerprint and an exact recompilation. It matches saved
field paths in the new sample independently of column order. If the
compiler cannot reproduce an otherwise verified query, inspect the KQL
and remap. A changed or hidden query blocks reads. Check the view and
permissions in Search before retrying.

APM checks the registry, installed binding and saved revisions again
before writing and reads back the result. These checks cannot serialize
two simultaneous writers. Coordinate changes and reload after a conflict
or an uncertain outcome. Do not repeat an ambiguous view creation.

## Verification and follow-up

Local fixtures cover both themes, keyboard navigation, immutable edits,
rollback, unlink, changed definitions, native refresh failure, service and
map isolation, metric selection and the Investigator handoff. The staging
read check recovered all four assignments from an existing log view
without rewriting it. Three private inline searches on the staging engine
checked a synthetic gauge, a failed incoming span and a failed dependency.
The gauge returned 40, the summary counted one failed request in the
correct interval and the map join returned the expected caller, child and
20 ms duration. These searches used no customer datasets. They do not
exercise stored metric or span view permissions. Model responses in the
browser suite are simulated.

A delayed comparison exposed a race during the Services eval. A row with
errors can move to Regressions as the previous window arrives. The filter
group reports when classification inputs are loading and the eval waits
for them before choosing a filter. A delayed fixture exercises the change.

Before scheduling, verify real metric and span mappings on eligible
datasets, test restricted readers and the actual scheduler identity,
measure latency and scan cost, and compare request and dependency counts
against the original source. A successful interactive test does not
prove the scheduler has access. Keep scheduled monitoring on direct
datasets until these checks pass.
