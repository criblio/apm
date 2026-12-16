# Embedded APM Investigator, 0.20.9

The existing APM package now carries one ADE agent. Its [instructions](../../config/agents/apm/agent.md),
[limits](../../config/agents/apm/agent.yml) and [Search grants](../../config/agents/apm/policies.yml)
live together. The [framework inspector change](https://github.com/criblio/cribl-search-app-framework/pull/126)
shipped in `@criblio/app-tooling` 0.5.4. APM retains the same three
app-wide GET grants and empty external proxy declaration.

## Evidence

- Checked the Leader catalog and operation details for dataset lookup,
  job submission, status, results and deletion. A bounded Search using
  workspace credentials returned a job ID, completed status and an NDJSON
  header followed by a result row. No DELETE was issued. The agent's
  effective access still needs a session test.
- Ran a clean Node 24 install, lint, type checks, 655 unit tests,
  dependency audit, static security checks, build and 51 local Chromium
  tests. The config tests pin the model, limits, JSON example, exact
  grant list and agreement between instructions and policy.
- Packaged and inspected `build/apm-0.20.9.tgz`. Compared the three
  agent files, host policies, schedules and proxies against source.
  The archive contains no second app or AppleDouble files.
- The deployment preview showed an upgrade from 0.20.8. All 34 provisioned
  searches were unchanged and the acceleration rules and fields were present.

## Staging checks

1. Check **Apps → Cribl APM** for version 0.20.9. Check **Permissions** for
   the existing app-wide dataset and saved-search GET grants.
2. Open **Alerts** or an incident and choose **Investigate**. The existing
   browser flow should receive the seed without starting a server session.
3. Verify the candidate artifact contains exactly the three agent files
   in `default/agents/apm/`. Check CI for the upgrade, backend readiness,
   hosted UI and Search smoke tests. These checks cannot verify ADE execution.

## Remaining work

Follow the [activation criteria](../server-side-investigations.md#before-connecting-apm).
The session base alone does not specify request bodies, lifecycle events
or result retrieval. Keep the provider and triggers disabled. Wildcard
grants cannot enforce job ownership or a single selected dataset.
