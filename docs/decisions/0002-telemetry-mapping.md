# ADR 0002 · Telemetry mapping and Dataset Views

Proposed December 21, 2026. Read-time transformation deferred December 22.
Accepted for on-demand mapping December 23, 2026.

## Current decision

Monitor direct OTel datasets under [ADR 0003](0003-application-monitoring.md).
Keep existing Dataset Views available for browsing, coverage checks and
bounded trace previews. Allow a [manually reviewed mapping](../sessions/2026-12-23-map-telemetry.md)
to a new private view. Link it to an existing application or register a
new preview. Keep all mapped reads explicit. View-backed monitoring and
the mapping pilot remain outside the
[0.30.0 release gate](../../ROADMAP.md). Investigator grants stay unchanged.

Separate mapping feasibility from publishing a view. The [December 23
probe](../sessions/2026-12-23-mapping-feasibility.md) demonstrated a
log projection with the existing APM readers. A program field yielded
candidates on 9.1% of the events. None exactly matched an instrumented
service. Start by reviewing attribution and unmatched coverage before
considering a persistent binding. Verify each source on the target Leader
and exercise a saved view under the intended identities before monitoring.

## Context

A shared dataset such as `main` may contain multiple applications. The
service names, units and correlation fields in logs and metrics vary.
[Dataset Views](https://docs.cribl.io/search/dataset-views/) evaluate a
saved query at read time. Cribl documents supported federated v2 and
engine-hosted Search datasets as potential inputs. The staging Leader
rejected the engine-backed OTel source on December 22. See the
[compatibility record](../sessions/2026-12-22-dataset-views.md#leader-validation).
Views cannot read native Metrics Datasets or
other views. View definitions exclude joins, unions, macros and indirect
references. Results omit `_raw`. Retain `_time` and test effective ranges.

## Compatibility checks

Use the view ID in the same quoted dataset selector as a direct source.
Evaluate operators in the consuming query separately from the restrictions
on the view definition. A successful metadata request or a sample span
alone cannot establish compatibility with alerting. Compare the generated
read paths on the [same interval](../sessions/2026-12-22-dataset-views.md).
Never use the underlying dataset as a fallback for a failed view read.
A read-only member may receive a hidden query. Keep testing data access
independent of permission to edit the view.

Treat creation support as deployment-specific. Check the selected source,
then let the Leader validate the proposed view on an explicit creation
request. A successful view listing does not establish source eligibility.
Preserve the proposed mapping and surface a rejected source. Never switch
the source's Search version, move data or broaden access as a fallback.

## Mapping and publication

Keep one primary source per application and allow additional signal mappings.
Have a separate, manually invoked **ARE Telemetry Mapper** propose typed
field indices from a reviewed inventory of paths, types and counts.
The agent has no policy grants and receives no event values. APM validates
indices and compiles the same read-only projection for preview and publication.
Show exclusions, service groups, conversions and a second interval. Identity
remains an operator decision. Detecting collisions across namespaces and
showing redacted examples remain future work.
Use the existing Investigator for diagnosis.

Prefer standard OTel attributes. Map native metrics through explicitly scoped
[PromQL selectors](https://docs.cribl.io/search/build-a-metrics-query/)
including application and service labels. Reject ambiguous series.
Do not infer request counts from arbitrary log volume or invent trace IDs,
span timing or dependency edges. Show which capabilities have evidence.

The staging Leader catalog exposed `POST /m/default_search/search/dataset/views`
with required `id` and `query` and optional `description`, `earliest`
and `latest`. Use the signed-in operator's existing permissions. Require a
named operator review before any write. Read back the view, exercise it under
the intended principal and verify coverage before binding it. Keep definition
and grant changes out of the Investigator. Use a new ID on every revision.
Keep the registry schema unchanged. Verify linked view query fingerprints
and unrestricted time bounds before reads. This requires definition access
for mapped links. Ordinary registered view previews still allow hidden
definitions. Never silently replace a view.

## Service identity and optional signals · December 23

Treat log events, numeric observations and spans as evidence about a
service. Each reviewed mapping supplies a canonical service name within
one application. An operator can select a source field or assign a name to
an exact filter. Scope colliding namespaces and environments before linking.
See the [OpenTelemetry service identity conventions](https://opentelemetry.io/docs/specs/semconv/resource/service/).
Use exact, case-sensitive keys. Never match across applications or infer an
alias from similar text. Keep every view’s statistics separate to avoid
counting overlapping records twice. Incomplete coverage stays visible.

Preserve optional duration, reported rate and machine fields in a new
projection after review. Existing projections keep their original digest.
Only compare incoming server spans as request evidence. The UI describes
counts and changes. This decision introduces no alert or incident writer.

A member can explicitly read native CPU idle and memory used ratios for
an exact [host ID](https://opentelemetry.io/docs/specs/semconv/resource/host/)
in a verified placement. Require a matching name when provided, reject
ambiguous label sets and restrict readings to observed event times. Show
whole-host context separately. This does not enable the native catalog in a
secondary monitored application or imply process-level attribution.

## Source revisions and shared panels · December 24

Use immutable Search views for APM edits. Keep the registry stable and
store only view references, signal types, query digests and the active
revision per source in the application's shared links. Read legacy links
as a single revision. On edit, recover the original assignments only from
a verified definition that the compiler reproduces exactly. Bind fields
by path in a fresh sample. A replacement or restore switches the active
reference after confirmation. Unlink sets it to inactive. Keep earlier
views for rollback. See [the operator workflow](../sessions/2026-12-24-application-sources.md).

Reuse components where the underlying measurements are equivalent.
A verified span view can supply requests, duration and dependency edges.
A numeric view can supply samples to the Metrics explorer. Keep separate
queries and labels for log records. Only send displayed aggregate evidence
to an Investigator on an explicit request from a monitored service.
The agent continues to query the monitored source.

## Consequences

Each panel that reads a view incurs the cost of its projection.
Scheduled reads require separate validation. Benchmark cost and correctness before choosing
materialization. A view permission alone cannot constrain the current
app-wide grants. A name-only join or a second unrestricted general KQL
agent would let unrelated sources contaminate an investigation.
