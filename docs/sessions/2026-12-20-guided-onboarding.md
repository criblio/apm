# A dedicated first-run guide

On first launch APM opens `/setup` for a workspace with no saved source
and no APM searches. A focused guide shows one task at a time. Configuration
keeps its settings navigation. Use **Exit to Configuration** for other workspace
options and **Open setup guide** or **Resume setup** to continue.

![The telemetry step in dark mode](screenshots/2026-12-20-guided-onboarding/setup-dark.png)

The guide checks event storage, then reviews and confirms the workload.
If only some searches were installed, it directs the operator to Configuration
to reconcile them. Changing a saved source still requires the separate
[start-over review](2026-12-20-start-over.md).

![Optional history after successful verification](screenshots/2026-12-20-guided-onboarding/setup-metrics.png)

## Metrics

**Skip for now** completes setup without querying or writing metrics.
If export is disabled the guide omits the offer. **Backfill last 24h** shows
the source and destination before **Write metrics** starts the operation.
The guide checks the shared settings and schedule definitions again before
using the same coverage and window logic as Configuration and the CLI.
It accepts Search completion totals as well as the older export counters.
Ambiguous completion rows leave the export unverified.

Keep the tab open. Within one tab both views share the operation and its
progress. Closing or reloading the tab interrupts tracking. Check Search
History before trying again. Overlapping jobs across tabs or CLI sessions
can double counts. Backfill fills time before the first sample of each
metric within the last day. It cannot repair internal gaps.

## Verification

- Use the [operator steps](../../README.md#3-point-it-at-your-data-and-provision)
  for a new installation. Check **Previous**, the skip path and the link to Traces.
- In a configured workspace use **Configuration → Open setup guide**.
  Check the confirmation, cancel it and skip. Return to Configuration and
  verify the settings sections are still available.
- Local Chromium fixtures cover fresh and interrupted installs, both themes,
  keyboard navigation, a narrow viewport, a ten-minute gap, missing statistics,
  disabled metrics and edits before confirmation. Screenshots use simulated data.
- The staging dry run found 35 unchanged saved searches and current acceleration.
  The guide needs no additional grants.
