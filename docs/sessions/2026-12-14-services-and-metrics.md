# Services and Metrics for incident diagnosis

## What the on-call engineer needs

1. Find services whose behavior has changed and distinguish them from services with steady background errors.
2. Inspect a service without losing the time range. Follow the evidence to a trace, a log, a dependency or a metric.
3. Know which store produced a value and how it was calculated. Distinguish missing samples, insufficient access and a failed refresh.

The previous explorer had a native query path, but combined discovery across stores, silently tried the dataset after some native failures and missed native histogram types. Service Detail had an empty Dependencies view and several tabs with links in place of evidence.

## Design and acceptance checks

### Services

The catalog sorts by health and then traffic. **Regressions** uses the existing error baseline, traffic and operation checks. **Other errors** keeps observed errors visible without classifying them as a regression. Comparing the selected range with the previous window can yield a different result from the scheduled alert evaluator, which uses a fixed window and persistence rules. This work leaves those rules unchanged.

![Service catalog with health filters and trends](screenshots/2026-12-14-services-and-metrics/services.png)

- Choose a filter, search by name and sort the table using the keyboard. Clear the filters to recover the full list.
- Open a service. Verify the time range and compare its request counts and latency with the catalog. The native percentile cards use the same windowed percentile gauges as the catalog. These values summarize per-minute percentiles.
- Use **Traces**, **Logs**, **Errors** and **Dependencies**. Each should show service-scoped evidence or a reason why it is unavailable. Log severity filtering and the linked trace IDs should work even when request metrics are absent. Database peers appear in Dependencies when client spans identify them.
- Follow **Explore metrics** and verify the service and range. Use the browser back button to return to the previous tab.

![Service overview and navigation](screenshots/2026-12-14-services-and-metrics/detail.png)

### Metrics

The native catalog combines the active summary with metadata so an idle metric is still discoverable. It uses the framework catalog and query clients. Native histograms default to p95. The APM minute counters use windowed sums divided by elapsed seconds. Cumulative counters use PromQL rate. Native label discovery determines the available service and grouping fields.

![Native metrics grouped by outcome](screenshots/2026-12-14-services-and-metrics/metrics.png)

- Search for a metric, press Enter, group by an available dimension and inspect the PromQL. The chart and comparison table show up to eight series ranked by latest value.
- Reload the URL. Verify the metric, aggregation, time range and filters persist. A missing label should offer filter recovery.
- Choose **Search dataset** to query older normalized or wide-column metric rows. The two sources can have different types for the same name. A failed or empty native query must stay on the selected source.
- Deny a request during refresh. Verify the previous data remains visible with a warning. Restore access and retry.

## Validation

All screenshots use synthetic fixtures. Local verification covered lint, TypeScript, 626 unit tests and 26 Playwright checks, including both themes and a narrow viewport. Package inspection, the dependency audit and static security checks passed.

A browser-only asset override in the authenticated Cribl host returned 1,877 native metric names, a populated request chart, two outcome series and data in every service evidence tab. The legacy source and permission failures were tested with fixtures. The live fault-injection suite was not run as part of this UI change. There are no new dependencies, policy grants or scheduled search changes.
