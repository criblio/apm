# Send your first trace to Cribl APM

APM reads OpenTelemetry spans from Cribl Search. Send OTLP to a **Search
OpenTelemetry Source**. The APM app URL is for the UI. If a Search dataset
already contains one event per span, skip to [Check a request](#check-a-request).

For a new installation, use a Lakehouse Engine for fast trace searches.
Federated Cribl Lake traces also work if they have the same fields.
APM still needs a ready engine serving `metrics` for dashboard time series
and a separate event dataset for alert, incident and deployment history.
Native metrics and correlated logs are optional. Logs alone cannot produce
a trace or a service map.

## 1. Configure Cribl Search

Use a workspace with Search ingestion enabled and Search Editor or higher.
Ask the workspace administrator to provision the engine and review
[APM access](../README.md#review-access-before-sharing-apm).

1. In **Search → Data**, create a Search dataset for spans on your
   Lakehouse Engine. Choose an ID such as `app_traces` and set retention.
   Keep the ID for APM. Leave `metrics` and `apm_events` for their own data.
2. Choose **Add Source → OpenTelemetry**. Give the Source a unique ID.
   Select **gRPC**, keep TLS enabled and select token authentication.
   Copy the displayed address and port, usually 4317 for gRPC.
   Store the Source token in your secret manager.
3. If the storage selector appears, choose **Logs** to keep spans and logs
   or **Both Logs and Metrics** to receive native metrics too. **Metrics**
   alone drops spans. Save the Source.
4. Review datatyping and **Dataset rules**. Route this Source's spans and
   related logs to the dataset from step 1. Keep OTLP fields intact.
   If sending native metrics, check that metric rules select `metrics`.

[Cribl's OTLP ingestion guide](https://docs.cribl.io/search/source-opentelemetry/)
covers Source permissions, authentication, rules and HTTP alternatives.
Direct ingestion works without Cribl Stream. If you already use a
[Stream OTLP Source](https://docs.cribl.io/stream/sources-otel/), enable
**Extract spans** before routing individual events to storage and verify
the resulting fields below.

## 2. Connect the application

### With an existing Collector

Add this exporter to the Collector's existing `exporters` section. Inject
`CRIBL_OTLP_GRPC_ENDPOINT` as the Source address and port without a URL
scheme, and `CRIBL_OTLP_TOKEN` as the raw token from step 1. Use the
Collector's runtime secret injection. Keep tokens out of Git and APM.

```yaml
exporters:
  otlp_grpc/cribl:
    endpoint: "${env:CRIBL_OTLP_GRPC_ENDPOINT}"
    headers:
      authorization: "Bearer ${env:CRIBL_OTLP_TOKEN}"
    tls:
      insecure: false
```

Append `otlp_grpc/cribl` to `service.pipelines.traces.exporters`, retaining
the current receivers, processors and other destinations. Only add it to
logs or metrics pipelines if you intend to export those signals. Check
`otelcol components` for the exporter type shipped with your distribution.
Older builds use `otlp/cribl` in both places.

### Starting from an instrumented application

Use the [ready-to-run Collector file](otel-collector.yaml) beside the
application. Its receivers listen on loopback and its only pipeline exports
traces. Supply the two environment variables above to the Collector, then
run the following from the repository root.

```sh
otelcol validate --config=docs/otel-collector.yaml
otelcol --config=docs/otel-collector.yaml
```

Configure an instrumented process or auto-instrumentation agent in the
same network namespace with the following environment. Pick a stable
service name per application. Restart the process and exercise a real
HTTP or RPC operation. These variables configure an installed SDK or
agent. They cannot instrument an application by themselves.

```sh
OTEL_SERVICE_NAME=orders
OTEL_TRACES_EXPORTER=otlp
OTEL_EXPORTER_OTLP_TRACES_PROTOCOL=http/protobuf
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://127.0.0.1:4318/v1/traces
```

The agent sends local HTTP to the Collector. The Collector sends gRPC over
TLS to Search. For separate hosts or pods use an appropriately secured
receiver and its reachable address. For direct export without a Collector,
configure the agent's OTLP/gRPC exporter with the Search Source's HTTPS
endpoint, port and bearer authorization header through the SDK's secret
configuration. Check [OTLP exporter settings](https://opentelemetry.io/docs/languages/sdk-configuration/otlp-exporter/)
and [Collector configuration](https://opentelemetry.io/docs/collector/configuration/)
for your distribution.

## 3. Check a request

1. Open **Search → Data → Live Data** and find your Source. Verify
   the corresponding span in your dataset over the last 15 minutes.
   Replace `app_traces` in this read-only example.

   ```kusto
   dataset="app_traces"
   | where isnotnull(end_time_unix_nano)
   | project _time, service=tostring(resource.attributes['service.name']), name, kind, trace_id, span_id, parent_span_id, start_time_unix_nano, end_time_unix_nano, status.code
   | limit 5
   ```

2. In **APM → Configuration**, browse or enter that same dataset ID.
   Select **Check last 15 minutes**, then **Preview trace**. Look for your
   service and operation. You can do this before any scheduled searches run.
3. Continue to event storage, review the proposed dataset and retention,
   then confirm creation or reuse. Preview and create the scheduled searches.
   Once APM verifies their definitions, use **Traces** immediately.
   Check **Diagnostics → Scheduled results** after two cycles for exports
   and history. Backfill is optional.

| What you see | What to check |
| --- | --- |
| No events | Check the Source address, TLS, transport, token, receiver reachability and active traces pipeline. Send a new request. |
| Live Data has spans but the dataset is empty | Verify the dataset rule, ingestion time and event timestamp. Try the one-hour check for sparse traffic. |
| Missing span timestamps | APM expects decoded OTLP rows with `_time` in seconds, `start_time_unix_nano` and `end_time_unix_nano`. A raw batch in `resourceSpans` needs extraction. |
| Unknown service or broken waterfall | Preserve `resource.attributes['service.name']`, `name`, `kind`, `status.code` and hexadecimal `trace_id` and `span_id`. Child spans need `parent_span_id`. Propagate context across services. |
| Spans appear but request charts are empty | Check for inbound SERVER or CONSUMER spans, the scheduler and the engine serving `metrics`. Client and internal spans alone do not establish inbound traffic. |
| Dataset list denied | Enter a known ID directly. Ask an administrator to check Search access and App Settings → Permissions if preview or provisioning fails. |
