# APM 0.19.5 shared provisioning and eval

Framework PRs [122](https://github.com/criblio/cribl-search-app-framework/pull/122)
and [123](https://github.com/criblio/cribl-search-app-framework/pull/123) shipped
through app-utils 0.13.4. APM keeps its settings key and provisioning defaults.
The UI, backend preview and CLI share KV validation. The CLI scopes its own
request to APM. Only a confirmed absent key permits defaults.

- The main staging dry run found 34 unchanged searches and all accelerated fields.
- Local verification passed 546 tests, lint, type checks, static security and
  package inspection. Backend authorization remains read-only for Search.
- The eval uses the installed host session, framework credentials for KQL,
  and homelab flagd readback. See CLAUDE.md for incident isolation controls.
  The matrix has 13 injected faults and one passive observation.
