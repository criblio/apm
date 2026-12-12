# APM 0.19.0 lifecycle prototype

This change disconnects server investigations pending ARE. [Upgrade and
credential cleanup](../server-side-investigations.md) covers the former
integration. Keep the browser investigator and the provider hook on Alerts,
Incident and Investigate. Preserve the immutable Search evaluator.

- Staging dry run against 0.18.3 found 34 unchanged searches and one retired
  search with its legacy notification. No target credentials were read.
- The SDK and staging OpenAPI both declare upgrade and uninstall hooks.
  [Lifecycle behavior and validation](../development.md#app-lifecycle)
  include the first-run fallback and separate readiness checks.
- Local validation covered 533 unit tests, seven browser cases, type checks,
  lint, dependency audit, static checks, packaging, bundle inspection and
  release evidence. UI tests simulate denied access, stale versions,
  successful retry, later failure, old opt-in and an old transcript link.
- Live CI upgrades the existing validation app. Fresh installation, missed
  hook and uninstall are simulated locally. Never uninstall shared APM for
  a lifecycle test. Backend status does not imply Search reconciliation.
