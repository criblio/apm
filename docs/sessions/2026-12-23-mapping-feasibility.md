# Mapping existing data into APM

December 23, 2026. Feasibility review for [ADR 0002](../decisions/0002-telemetry-mapping.md)
after the v0.24.0 pilot. The proposal keeps the [v0.30.0 release criteria](../../ROADMAP.md)
unchanged.

## What the platform promises

Both the [Search 4.21.2 announcement](https://docs.cribl.io/search/release-notes/release-v4212/)
and the [Dataset Views guide](https://docs.cribl.io/search/dataset-views/) include
Search datasets on Lakehouse Engines. The guide also lists federated v2
CSV, JSON and Parquet sources and excludes v1 datasets, native Metrics
Datasets and views of views. The [federated v2 guide](https://docs.cribl.io/search/federated-v2/)
describes a different storage path. Do not classify engine compatibility
from the presence or absence of a version field alone.

A view can filter events and transform fields with `extend`, `project` and
[`bag_pack`](https://docs.cribl.io/search/bag-pack/). A definition cannot use
`union`, `join`, macros, nested searches or indirect field references. Generate
literal field paths from a validated mapping. Preserve `_time` explicitly.
The view strips `_raw`, so expose only approved fields and screen message
content for sensitive data before sharing. Persisted time bounds intersect
the reader's time window and can silently shorten baselines.

## Deployment evidence

The [December 22 tests](2026-12-22-dataset-views.md#leader-validation)
received HTTP 400 on two staging builds. The December 23 staging Leader
reported `27.1.1-nightly.20261223T0130`. Its operation catalog still exposes
the view collection and item APIs. There were no visible views at preflight.
The two engine inputs in this test differ. The shared logs source omits
`searchVersion` and the OTel source reports `v1`. A federated S3 dataset
reports `v2`. All eight visible federated Lake datasets report `v1`.

On this Leader we created private test views for the fixed 16:35–16:39
UTC interval after checking both ID namespaces. We verified exact
definitions before cleanup. All test IDs are absent. No source version,
grant, APM binding or schedule changed.

| Source | Publication and reads |
|---|---|
| Engine, shared logs, version omitted | Accepted. The APM log projection returned 230 mapped rows, seven service candidates, 30 hits for one candidate and one error. |
| Engine, instrumented OTel, explicit v1 | HTTP 400. Search rejected the dataset as a Lakehouse input. Confirmed absent. |
| Federated S3 v2 | Accepted. The projection matched direct aggregates for 14,607 events and 6,928 in the second half. |

One direct read in the shorter log interval returned 103 rows and no
errors while the view returned 111 and one. Three repeat direct reads
agreed with the view. The cause is unknown. The [operator workflow](2026-12-23-map-telemetry.md)
requires both intervals to agree before linking and offers a read-only
recheck. The comparison establishes aggregate agreement only.

## Does the mapping work on real logs?

We ran private, bounded reads against the shared engine dataset. Two
successive intervals on December 23 separate discovery from a check on
different data. The mapping used the same field names and conversion rules
in both. Only counts are retained here.

| UTC interval | All events | Syslog-like | With program and usable severity | Distinct program candidates | Error-level logs |
|---|---:|---:|---:|---:|---:|
| 16:35–16:37 | 1,246 | 1,211 | 119 | 7 | 0 |
| 16:37–16:39 | 1,274 | 1,250 | 111 | 6 | 1 |

In the combined four minutes, 230 of 2,520 events (9.1%) supplied a program
candidate. We tested the projected data with the existing
[`logServices` and `searchLogs` queries](../../src/api/queries.ts).
All 230 rows had timestamps, log bodies, numeric severity and matching
nested program identifiers. The service filter for one candidate returned
30 rows, matching the count for that candidate in the full result.
The error threshold returned one row. No trace or span evidence was
created.

None of the seven distinct identifiers exactly matched the 17 services
observed in the instrumented dataset. The two datasets could describe
different applications. Do not bind them by inference. Among the 2,231
syslog-like events without a program, 2,226 had a hostname and those
grouped into just three hosts. A host can run several services. Show these
groups as infrastructure evidence and keep unmatched events visible.
The other 59 events did not satisfy this syslog test.

### Reproduce the inline test

Run in Search with an explicit short interval. This projection tests the
shape consumed by the Logs page. The program is a candidate label only.
An operator must approve the service association before use. The severity
conversion is one proposed mapping from [syslog levels](https://datatracker.ietf.org/doc/html/rfc5424#section-6.2.1)
to [OTel severity bands](https://opentelemetry.io/docs/specs/otel/logs/data-model/).
The live sample exercised three severity levels. A synthetic check accepted
all eight levels and excluded negative, out-of-range, null and nonnumeric
inputs. Preserve original severity text and reject unknown codes. The [OTel syslog mapping](https://opentelemetry.io/docs/specs/otel/logs/data-model-appendix/)
places the program in `syslog.identifier`.

```kusto
dataset="main"
| where isnotempty(message) and isnotempty(severityName) and isnotnull(facility)
  and isnotempty(appname) and tostring(appname) != "-"
  and tostring(severity) in ("0","1","2","3","4","5","6","7")
| extend code=tolong(severity)
| project _time, body=tostring(message), severity_text=tostring(severityName),
    severity_number=case(code==0,23, code==1,22, code==2,21, code==3,17,
                         code==4,13, code==5,10, code==6,9, 5),
    resource=bag_pack("attributes",bag_pack("service.name",tostring(appname))),
    attributes=bag_pack("syslog.identifier",tostring(appname),
                        "syslog.facility.code",tolong(facility))
| extend name_key=tostring(resource.attributes['service.name'])
| summarize events=count(),
    timed=countif(isnotnull(_time)),
    named=countif(isnotempty(name_key) and name_key==tostring(attributes['syslog.identifier'])),
    with_body=countif(isnotempty(body)),
    classified=countif(severity_number>=5 and severity_number<=23 and isnotempty(severity_text)),
    severity_levels=dcount(severity_number),
    error_logs=countif(severity_number>=17),
    linked=countif(isnotempty(trace_id)),
    spans=countif(isnotnull(end_time_unix_nano)),
    service_candidates=dcount(name_key)
| limit 1
```

The final `extend`, `summarize` and `limit` measure the projection. Do not
include those three stages in a log view. The shape above is specific
to this sample. Other sources need their own field paths, type checks,
timestamp interpretation, units and reviewed service rules.

## Other signals

The real sample contained zero `generic_metrics` records, zero paired
`_metric` and `_value` fields, zero trace/span ID pairs and zero paired
span timestamps. This says nothing about other time ranges or untested
field names. Two private `print` fixtures exercised the existing query
builders with their source replaced by a projection. No data was ingested.

- **Gauges.** Three percentage observations (10, 20 and 70) from two
  systems were converted to ratios. Projecting `datatype="generic_metrics"`,
  a top-level `['service.name']`, `_metric`, `_metric_type` and `_value`
  let `metricSampleRecords` and `metricServices` recover three samples
  and two services. The filtered `metricTimeSeries` mean for the first
  system was 0.15. Require an explicit metric type, unit and temporality.
  This tests numeric event rows. Native Metrics Datasets require PromQL.
- **Spans.** Two input records supplied request, step and parent IDs,
  start/end epoch nanoseconds, role, action, system and outcome. Projecting
  them onto the OTel paths produced one trace with two spans and one
  failed dependency edge through `previewSpans`, `traceSpans` and
  `dependencies`. In the [waterfall conversion](../../src/api/transform.ts)
  the 20 ms child measured 20,000.5 µs and the edge query measured
  20,000.256 µs. Preserve timestamp strings and test precision explicitly.
  Never generate IDs or parent relationships from proximity.

These fixtures exercised inline queries. They do not test the view
validator, reserved fields, effective reader permissions or scheduled cost.

## Proposed operator experience

1. In **Manage applications**, select an application and **Map a signal**.
   Choose an authorized dataset, a scope filter and a time range. Offer a
   logs-only application as an explicit option. Attaching a signal must
   never invoke the irreversible primary source reset.
2. Profile a bounded sample and propose fields. Start with explicit
   [OTel service identity](https://opentelemetry.io/docs/specs/semconv/resource/service/).
   Offer program, workload or infrastructure rules for operator review.
   Show counts for matches, ambiguous matches, excluded events and unknowns
   against the entire selected input. A host or program can remain unassigned.
3. Let the operator compare examples and check a second interval before
   accepting a rule. An explicitly invoked ARE mapper can suggest a typed
   plan from field paths, types and counts. Exclude raw messages, secrets
   and identifiers from the model input. Compile the plan in APM with
   bounded, read-only templates. Reject free-form model KQL. Allow a
   fully manual path. The Investigator continues to diagnose.
4. Use the same projection for preview and the proposed view. Explicitly
   select the source type and execution identity. If publication is
   unsupported, retain a preview and explain why. Never query through to
   the source after a denied or failed view read. Keep definitions private
   until reviewed and prefer new revision IDs. Require named confirmation
   for creation and separate review for sharing, replacing or binding.
5. Offer only supported features. Logs provide volume, severity and
   attributed evidence. Request events require a verified denominator,
   outcome, operation, duration and unit before enabling rate, error and
   latency charts. Traces need valid IDs and timings. Edges require real
   relationships. Keep native metrics separate with explicit application
   and service label selectors. Never treat missing telemetry as healthy.

## Before enabling scheduled reads

Test view contents under the actual operator, read-only member and schedule
identities. Compare a fixed interval and a narrower one, including the
previous window used in alerting. Verify exact rows, duplicate handling,
definition drift, revocation, cost and recovery on production-shaped data.
Use the [paired benchmark](../development.md#benchmark-a-dataset-view) for
a span-preserving view. A logs-only binding needs log checks independent
of the [span-oriented preview](../../src/routes/TelemetryPreview.tsx).
A successful inline projection establishes field compatibility only.
