# Developing Cribl APM

Start with [AGENTS.md](../AGENTS.md) for platform rules and APM exceptions,
[CLAUDE.md](../CLAUDE.md) for releases and testing, and the
[Search playbook](cribl-app-skill/skill.md) for KQL and provisioning.

## Live Preview

1. Use Node 24 (`nvm use`). The 1.4.0 CLI declares Node >=22.23.5, a
   higher minimum than the [Quick Start](https://docs.cribl.io/apps/quickstart/).
   Run `npm ci` and `npm run dev`. Dependencies come from public npm.
2. As a Workspace Administrator in a development workspace, open Apps →
   Create App. Reuse the ID `apm`, advance to the scaffold step and select
   Live Preview. Keep Vite running. Opening localhost alone lacks Cribl auth.
3. Use Chrome, Edge or Firefox. Allow local network access for your Cribl
   origin. Inspect the iframe console and redact sensitive values. Reload
   the Cribl tab after build changes. Restart Vite when switching workspaces,
   organizations or environments. Test Safari with an installed bundle.
4. Check browser history and reload a shared link under `/apps/a/apm/`.
   Keep only non-sensitive state in the URL. Safari uses memory routing.
   The Playwright helper takes the iframe path `/app-ui/apm/` instead.

## Code and checks

- `src/App.tsx` connects React Router and Capra. Use the Page Templates
  linked from [Capra](https://capra.cribl.io/llms.txt) and PostCSS `token()`.
- `src/api/cribl.ts` re-exports the framework Search client.
  `queries.ts` constructs KQL, `search.ts` orchestrates requests and
  `transform.ts` maps OTel rows. Reuse `@criblio/app-utils` for shared
  behavior. Provisioned searches, lookups and metrics cache panel data.
- Run `npm run verify` for lint, Vitest and project type checks. Run
  `npm run security:static`, `npm run package` and `npm run inspect:pack`
  for release changes. Validate UI through Playwright in a test workspace.
  Include constrained access, empty data, and interrupted requests.
- The GoatTown integration uses the external proxy. Review both proxy
  manifests, encrypted KV injection and the data sent to the service.
  See [server-side investigations](server-side-investigations.md).

## Updating the scaffold

Dependabot proposes weekly CLI updates. Vite loads the CLI's shipped
configuration and adds dependency deduplication. The asset path is internal,
so exercise preview on every bump. Use the [official starter](https://docs.cribl.io/apps/quickstart/)
or the [Search framework](https://github.com/criblio/cribl-search-app-framework)
for a new app. APM consumes the published framework packages.

From a clean commit, run `npx @cribl/apps@latest upgrade`, then `npm install`.
Review both managed instruction blocks, Vite changes, the lockfile, the
CLI engine requirement and the generated scaffold marker. The CLI release
and scaffold version can differ. Keep the Search-specific dedupe list.
Do not ship sample functions, schedules or grants. APM's deploy check
rejects policies. Review authorization changes separately with an admin.
Repeat the checks above and test Live Preview. See the
[Builder Guide](https://docs.cribl.io/apps/builder-guide/).

## Packaging and deployment

APM pins the archive to the committed app version. Bump it for a new
release and promote the exact tested `build/apm-<version>.tgz`. Admins
use Add App → Import from File for new installations and Upgrade for
existing installations. Check App user sharing and the installed API mode.

`npm run deploy` uses the target and OAuth credentials from local `.env`,
installs the archive and reconciles searches. Confirm the intended
workspace before running it. Preview reconciliation with
`npm run provision -- --dry`. Keep CLI credentials out of the iframe.
