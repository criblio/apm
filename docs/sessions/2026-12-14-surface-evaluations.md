# Installed UI checks for Services, Metrics and Service Map

The [read-only pass](../../FAILURE-SCENARIOS.md#check-the-installed-ui-without-injecting-faults)
runs with `npm run eval -- --surfaces`. It also runs once before the full
matrix. The report keeps page failures separate from outage detection.
No flags or incident state were changed during this evaluation.

## Results before the upgrade

All eight checks passed against installed APM 0.20.3 in 30 seconds using
the 0.20.4 checkout. The native catalog returned 1,877 distinct metric
names. The first pass exposed two test defects. Capra gives informative
empty banners the same role as loading messages. React Router can commit
a service filter after the select control displays it. The harness now
waits for the actual reads and the scoped PromQL expression.

The service checks require actual plots, operation rows, trace rows and
both error panels. Exact service names prevent incidental matches in
other service names. The overflow exercise requires a numeric value on
the grouped true series after independent evidence of exposure. 3D uses
Chromium software WebGL and checks the default view and a move to Callers.
This tests interaction and rendering readiness. It does not measure GPU
performance or score a map transition as a detected incident.

Local browser fixtures also exercise a failed read, empty logs, unrelated
service names, missing chart data, histogram grouping and navigation
without AI prompts. The high-cardinality fault was covered with fixtures
only. The live exercise still requires explicit selection.
