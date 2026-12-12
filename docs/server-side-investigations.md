# Retiring the server investigation integration

APM 0.19.0 keeps interactive Copilot in the browser, including alert and
incident seeds. The saved Search evaluator, history, grouping and incident
events continue independently. The optional provider in
[useServerInvestigations](../src/hooks/useServerInvestigations.ts) is
disconnected pending ARE validation. Old settings, deep links and environment
variables cannot turn it on. Existing transcripts are not imported.

## Upgrade checklist

1. Disable alert firing for the old connected app at the provider. Check for
   queued or running investigations. Upgrading the UI does not stop external work.
2. Run `npm run provision -- --dry` with the intended workspace credentials.
   Review the whole plan, including dataset and cadence. The deploy script
   still uses CLI defaults when app KV is unavailable.
3. On an approved apply, the CLI detaches the matching notification
   `criblapm__alert_notify_Notification_1` before retiring the obsolete
   `criblapm__alert_notify` search. Custom bindings require administrator
   review. For a UI-only install use Search administration to remove the
   old binding and search before using Settings provisioning. Check for
   orphan bindings even if the search is already gone.
4. Inspect references to `criblapm_cell_webhook` across products by ID.
   Remove an unused target through administration. Never export its token.
   Revoke or rotate all affected credentials and remove the obsolete
   `goattownEmbedToken` from App Settings KV, old CLI secrets and any
   manually configured external access. APM never reads or deletes shared
   targets or credentials. Remove obsolete repository settings if required.
5. Verify that firing and resolved events still appear, Copilot works,
   and there are no new investigation deliveries. Reverting to an old
   app build can restore the trigger. Keep the former connection revoked.
