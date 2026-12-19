# Database peers on Cribl Lake v2

On December 18, 2026, the demo Service Map lost database edges. The peer
job spent 268 ms queued and failed after 1.237 s of execution. Search used
v2 on the Parquet dataset and reported `query_execution_error`. The reader
logged runtime error code 10. The logs did not identify the internal cause.

## Reproduce in Search

Use the demo `otel_lake` dataset from 17:41:34.158 to 17:51:34.158 UTC on
December 18, 2026, or a window with similar OTel database client spans.

```kusto
dataset="otel_lake"
| where isnotempty(tostring(attributes['db.system.name']))
    and isnotempty(tostring(attributes['server.address']))
| summarize n=count()
```

Each predicate ran successfully on its own. Together they failed outside
APM, even without the span kind filter, semantic convention fallbacks or
latency aggregation. The following query returned 21,320 matches in the
same window. A matching row already requires both fields to be populated.

```kusto
dataset="otel_lake"
| where isnotnull(attributes)
    and isnotempty(tostring(attributes['db.system.name']))
    and isnotempty(tostring(attributes['server.address']))
| summarize n=count()
```

This points to Search execution when accessing multiple nested keys.
The reproduction establishes the behavior on v2. It does not isolate a
specific optimizer or reader defect.

## APM workaround and verification

Require `isnotnull(attributes)` in the initial span filter for database
and messaging dependencies. Both require a nested attribute to identify
the destination. Keep the current and legacy OTel keys and leave direct
service calls alone.

- The full database query ran in 2.606 s for the original hour ending at
  17:51:34.158 UTC. It returned six service-to-database edges with
  118,325 calls. Independently parsing the attributes as JSON gave the
  same endpoints, counts, errors and p95 values for every edge.
- For three failing messaging searches, the updated queries returned
  producer and consumer data over their original windows. We omitted
  metric exports to keep the validation read-only.
- The local build in the demo host iframe showed 11 services and peers
  and 21 edges without a database peer warning. These totals cover all
  types of edges and depend on the time window.
- `npm run verify` passed with 717 tests. The production build and all
  13 local Service Map browser tests passed.

![Service Map totals](screenshots/2026-12-18-v2-peer-query/map-counts.png)

Database peers use the live query once the app is updated. In a workspace
with messaging enabled, review the provisioning diff for
`criblapm__sysarch_messaging_deps`, `criblapm__metric_messaging` and
`criblapm__metric_msg_lat_p95` to update the scheduled definitions.
No deployment or provisioning was performed during validation.
