# Service metrics with traces in Cribl Lake

Demo ran APM 0.21.1 with spans and logs in `otel_lake` (Cribl Lake) and
the PromQL store in `metrics` (Lakehouse). The workspace settings named
`otel_lake`. The old dataset `otel` did not exist.

The installed searches had different sources. Request counts, operation
percentiles and edge latency used `otel_lake`. Five searches responsible
for the blank panels still used `otel`. Each matched the desired definition
after changing the source, including both inputs of the edge join.

| Panel | Saved search after the `criblapm__` prefix | Metric | Rows before export |
| --- | --- | --- | ---: |
| Services and Duration | `metric_req_lat_p50` | `criblapm_request_latency_ms` p50 | 25 |
| Services and Duration | `metric_req_lat_p95` | `criblapm_request_latency_ms` p95 | 25 |
| Services and Duration | `metric_req_lat_p99` | `criblapm_request_latency_ms` p99 | 25 |
| Status mix | `metric_status_class` | `criblapm_status_class_total` | 27 |
| Service Map | `metric_edge_calls` | `criblapm_edge_calls_total` | 35 |

The last column comes from running each corrected query without its
`export to metrics` stage for 04:55–05:00 UTC on December 18. Each
percentile covered five services in five one-minute buckets. Edge counts
covered seven links. Traffic called portal. Portal called assistant,
billing and dispatch. Assistant called billing, dispatch and model.
The map requires call counts even when edge latency samples are present.
The local build in the demo iframe also showed two links to one database
peer. A separate client-span query confirmed those links came from
dispatch and billing. They can appear even when service call counts are
missing.

The subsequent inventory check in demo found all five corrected definitions.
The metrics store contained 15 service latency series, status counts for
five services and call counts for all seven links. No backfill was needed
to restore the current panels.

## Traffic and ingestion timing

Only the SharpFlush traffic container restarted, at 05:59:41 UTC. The
portal entry-span counts for 05:54–05:58 were 479, 518, 497, 502 and 497.
The first five full minutes with variable pacing (06:00–06:04) had 346,
501, 597, 636 and 603 requests. The scheduled metric matched the first
four minutes but initially reported 216 for 06:04. A later read of the
same aggregation over Lake returned 603. Check the latest bucket against
settled spans before attributing a drop to an outage. The test did not
change schedules or replay any writes.

## Verify a repair

1. Check the selected workspace, installed version, source and live saved
   definitions. A newer checkout can include unrelated changes to alerting.
   Review the individual changes before applying them.
2. Read back the saved definitions. Check that the schedule and owner
   stayed the same. Allow a full scheduled interval and ingestion time.
3. In `metrics`, check for all three quantiles by `svc`, status counts by
   `svc` and `status_class`, and edge counts by `parent` and `child`.
   Compare the same time window in Services, Service Detail and Service Map.
   A successful preview alone cannot confirm delivery.
4. Handle missing history separately. Search job bounds expressed as
   numeric strings use epoch seconds. Millisecond strings targeted an
   empty future interval in demo. The backfill coverage probe still uses
   milliseconds. Check coverage before writing any historical metrics.

## Separate event storage constraint

The alert evaluator, incident grouper and deployment event writer reported
`Dataset 'otel_lake' is not a search engine dataset`. APM currently writes
its alert, incident and deployment events back to the span dataset via
`export to search`. These writes need a Search Engine dataset. Fixing the
five metric sources leaves this limitation in place. The default
`opentelemetry_demo` acceleration rule routes to `otel` and does not apply
to this Lake source.
