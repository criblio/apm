# Map telemetry to an application

For current navigation, editing, testing and recovery, see [Application
data sources](2026-12-24-application-sources.md). This entry records the
original creation workflow.

December 23, 2026 · 0.24.3 candidate · [ADR 0002](../decisions/0002-telemetry-mapping.md)
· [Leader tests](2026-12-23-mapping-feasibility.md)

## Operator walkthrough

1. Open **Applications → Manage applications → Map telemetry** in a trusted
   installation. Select logs, metric events or spans. Choose a direct Search
   dataset. Inspect up to 200 events over 10, 30 or 60 minutes, ending four
   minutes ago. APM extracts up to 120 eligible scalar paths in the browser.
   A sparse sample can miss fields. Arrays, deep objects, sensitive key
   patterns and unsupported keys are excluded.
2. Check the proposed columns against their meaning. To assign one service
   to an application subset, choose an exact field filter. Enter its value
   and specify the service, or choose **Find services** to inspect up to
   100 service names from spans in an existing dataset over the same interval.
   Resolve namespace collisions before assigning a name. Program and host
   labels need operator review.
3. Optionally inspect the schema in **Optional ARE suggestions**. Field names
   can themselves be sensitive. **Ask ARE** creates a retained session for
   the separate `telemetry-mapper` agent. Only paths, types, counts, indices
   and role metadata go to the model. No event values, source ID, filters
   or view definition are sent. The agent has no API policies. APM accepts
   only roles for the chosen signal and distinct, in-range indices. Suggestions
   replace field selections. Review them manually. If session access or a
   result fails, keep using the local form.
4. **Preview mapping** counts input and exclusions, checks timestamps and
   signal fields over the full window and its latter half, and shows up to
   20 groups. Each half must have events. Review the projected KQL and
   intended service names. Query limits bound returned rows, while scans
   still depend on source volume. Preview uses four sequential jobs.
5. **Create private view** persists the exact projection without time bounds
   under a new ID. Message content and service names will be visible to
   permitted readers. Search decides eligibility and ownership under the
   current member. Check ID availability, create once, verify the creation
   marker and definition, then compare both aggregate windows. Check again
   only reads the view. Never retry an ambiguous POST or fall back to the
   source. If rejected, edit the mapping or try a supported source. Review
   any unlinked view in Search before creating another revision.
6. Choose an existing application or a new preview. **Review link** shows
   the target and affected keys. **Confirm link** shares the link with
   everyone using APM. Sharing the actual Dataset View requires a separate
   action in Search. Linked reads require definition access to verify the
   query fingerprint and unrestricted time bounds. Ordinary pre-existing
   view previews remain available to readers with hidden definitions.
7. Open **Mapped signals** in the application directory. A standalone
   preview opens its linked view directly. With multiple links, open
   **Services** and select a name. Use the sidebar to explore each signal. Numeric event samples use a single unit,
   multiplier and gauge or cumulative counter type per view. Inspect a
   service's one-minute min/max ranges. Spans use real IDs, nanosecond
   times, OTel kind and status codes and optional parent IDs. Check a trace
   with the existing preview. No rates, RED metrics or topology are inferred
   from logs or metric events.

## One service with multiple sources

[Service detail](screenshots/2026-12-23-map-telemetry/service.png)
uses synthetic data. Start with any available source. In **Services** open
one name and choose **Add telemetry**. Keep the application selected.
Map another dataset’s canonical service field, or select **Limit to field**,
enter the exact alias and choose **Assign to** for the current service.
Review the proposed service names before publishing. A name mismatch
produces a different service. Never merge colliding namespaces.

The directory reads up to eight verified views sequentially, with up to
500 service names per view. Select a different view to include it when
there are more than eight. The detail page filters each view by exact name
and compares two equal intervals, showing up to 40 groups per source.
Unavailable views and partial results are labeled. Multiple views of one
signal retain their own counts. Metric ranges show measured values.
APM never treats a cumulative counter as a rate.

The mapper inspects structured scalar fields for likely durations, rates,
host IDs and names. Choose units explicitly if ambiguous and skip fields
that mix units or contain totals. Valid durations become milliseconds
and reported rates become values per second. The display distinguishes
log throughput from the mean reported rate. Free text is not parsed.
Older views without these fields remain readable. Publish a new reviewed
projection to retain additional evidence. Do not overwrite the original.

A source with machine identity gets a grouped placement check for up to
20 recent hosts. **Check host metrics** uses the member’s native metrics
access to read CPU idle and memory used ratios for that stable ID. CPU busy
averages simultaneous core readings and subtracts idle from one. Require
an unambiguous identity and samples inside the first and last observations.
A hostname alone can be displayed. It cannot authorize a metrics lookup.

A 200-event staging source sample had host fields and no detected timing
or rate markers. A separate 15-minute check found no matching hostname
among ten candidate values and the active host utilization series. A known
metrics host ID returned both readings. Synthetic Search jobs verified
enriched and legacy logs, metric events, spans and host grouping separately.

## Browsing an existing log mapping

Open the application again after upgrading. Existing log links open the
[log overview](screenshots/2026-12-23-map-telemetry/log-overview.png)
without recreating the Dataset View. The sidebar changes with the signal.

- **Overview** counts events across the selected range, charts volume and
  lists up to eight services ranked by errors. Warnings use OpenTelemetry
  severity 13–16. Errors include fatal events at severity 17 and above.
- **Services** lists up to 500 services and flags a truncated list. Filter
  by name. Choose the name for service detail or the error count to inspect
  errors for that service. Both links keep the selected time range.
- **Logs** shows the newest 200 records by default. Filter by service,
  severity or message text and choose up to 1,000 records. **Errors** keeps
  the error threshold in place when applying filters.
- Every panel checks the registered view before querying it. A hidden,
  changed or inaccessible view stops new reads. A failed refresh marks prior
  results as stale. No link opens the installed application's traces.

## Safety and recovery

Use the member's existing Search rights for dataset and view metadata and
view creation. No new app-wide grants. Keep definitions private until an
administrator reviews the projection, source access and log content. New
links store the application ID, primary source, signal type, view ID and
SHA-256 query fingerprint under `applications/<applicationId>/signals`.
They contain no telemetry samples. The shared KV record detects drift.
Access still depends on Search permissions. Serialize edits because KV has no atomic
compare-and-swap. On uncertain writes inspect the current state before
trying again.

A new preview saves the signal record before updating the registry. A
failed registration can leave an unreferenced key and a private view.
Replacing a preview or starting over retires the original application ID.
Old keys are never silently reassigned. Reconcile leftovers explicitly
with an administrator. This pilot includes no automatic removal, editing
or sharing of Search views. Closing after creation keeps the view.

## Verification and scope

Run `npm run verify`, package and inspect 0.24.3, and run
`npx playwright test --config playwright.local.config.ts tests/local/applications.spec.ts tests/local/server-investigator.spec.ts`.
The browser fixtures cover both themes, existing and new applications,
operator-selected service identity, lost receipts, changed counts,
definition denial, metric charting and preservation of the fields after
failed publication. The [review screen](screenshots/2026-12-23-map-telemetry/mapping-light.png)
uses synthetic data.

The compiled log preview on the fixed staging sample returned the same
230 attributed events and one error. The timeline and service queries
each counted the same 230 events and one error across seven services.
Browser fixtures exercise both entry points, keyboard navigation, service
drilldowns, reloads and failures without cross-application reads.
Synthetic Search fixtures exercised
text severity, metric scaling (21 to 0.21), a failed span and per-service
grouping. The verified real log view and the federated control do not prove
support for every generated view or reader. Mapped reads are on demand.
The installed application's source, Investigator, dashboards, monitor
inputs and history stay unchanged. Native Metrics Datasets still use
PromQL. Keep scheduled view reads outside the [release gate](../../ROADMAP.md).
