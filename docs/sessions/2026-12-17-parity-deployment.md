# Comparing 0.21.2 on staging

Follow-up to the [backend design](2026-12-17-backend-comparison.md) and
[first payment replay](2026-12-17-parity.md). The demo ended and the
installation is cleared for staging validation. KQL remains the only
writer. The second endpoint compares cached decisions without dispatching
agents or adding a dependency to the alert path.

## Investigator changes

- Use four stepped PromQL trends for timing and two instant measurements
  for each window. Compare matching operations on both sides. Grid-aligned
  trend samples cannot establish exact totals. The prior healthy control
  had 544 requests and summing the inclusive trend gave 562.
- Keep the same two bounded Search jobs. Fetch the sampled span, its
  parent, then errors and remaining spans in chronological order up to
  25 rows. Display by time and flag possible truncation. On the previous
  two retained samples the target was at position 32 of 65 and 40 of 48.
  The new query recovered the target and all 11 and 12 spans respectively
  on its path to the root. Other branches may still be missing.
- Preserve the original six-read checks for older reports. Never rerun
  a tool on reopen. Keep the paired test opt-in and require actual
  trend charts even when exact-window measurements are visible.

## Deployment and checks

- Node 24 passed lint, 734 tests, project and evaluation type checks,
  build, package inspection, static security checks and 88 Chromium tests
  against the rebuilt bundle. The original preview still contained the
  six-query task until the rebuild.
- The dry run found 0.21.1 installed, 33 unchanged searches, one update to
  `criblapm__home_alerts` and one new projection `criblapm__decision_inputs`.
  Acceleration was current. The added query GET grant permits arbitrary
  queries. The endpoint checks the scheduled definition and calls only the
  fixed cached projection.
- Exercise service and operation latency, volume boundaries, silence,
  absent references, background noise and recovery with synthetic inputs.
  A separate cascade test checks membership and deduplication. Absent
  reference data cannot establish a recovery. Treat it as unknown.
- Repeat the [paired benchmark](2026-12-17-parity.md) on the same payment
  windows. No active fault, incident closures or changes to shared settings
  are needed. Check the backend result once fresh inputs are available.
  Unknown outcomes, unobserved fires and missing membership are coverage
  gaps. Do not retire the writer on the strength of healthy rows alone.
