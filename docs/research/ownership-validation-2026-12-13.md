# APM saved-search ownership validation

13 December 2026 · Main staging workspace · APM 0.19.3

## Decision

Keep the existing 34 searches in place. The tested backend could create and
update an app-owned search. Its PATCH against a CLI-created search returned
403. An ordinary update is not a demonstrated ownership migration path.
Do not delete or recreate existing searches as a fallback.

## Test conditions

The test used a separate, temporary Strict-mode app, `apmownercheckccb3bcc`.
APM itself retained its existing read grants. Before installation, the CLI
confirmed that the app ID and both temporary search IDs were unused. The
temporary app declared POST on `/m/default_search/search/saved` and GET and
PATCH on the two exact item paths. It had no Search job or delete grant.

Both test searches used `print ownercheck=1` with scheduling disabled.
Each patch sent the same definition with a changed test description.
The CLI independently checked each definition after the backend request.

| Temporary search | Creation | Backend PATCH | Readback |
| --- | --- | --- | --- |
| `apmownercheckccb3bcc__legacy` | CLI, creator only | 403 | Original description, unchanged creator, no appOwner |
| `apmownercheckccb3bcc__native` | Backend POST 200 | 200 | Updated description, matching app and installation IDs retained |

The negative case produced a nonzero probe exit because the harness flags
every rejected write. Both searches remained disabled. Cleanup removed both
test searches and uninstalled the temporary app with `force=false`. Follow-up
reads verified absence. A before-and-after comparison of IDs, names, queries,
descriptions, creators, app owners and schedules matched for all 34 APM rows.

This result covers one workspace, policy configuration and pair of test
objects. It does not identify the precise authorization rule responsible for
the 403 or establish cross-installation isolation. No scheduled job ran as
part of this probe. Execution rights, result visibility, history retention,
notification bindings and ownership across reinstall remain unverified.

## Next decision

Ask the Search team under SEARCH-17151 for a supported, administrator-approved
transfer path that preserves saved-search IDs and dependent history and
bindings. The documented saved-search move operation targets Pack context.
Until transfer is verified, keep existing provisioning under the current
administrator workflow. Evaluate native backend creation separately for fresh
installations, including the permissions needed at scheduled execution time.

## CI evidence

- [Lifecycle preview master run](https://github.com/criblio/apm/actions/runs/49044932573) passed with a retry of the live alert transition test.
- [Ownership review master run](https://github.com/criblio/apm/actions/runs/49045617082) passed all six live tests. The deployed preview reported 34 matches and zero invisible, changed or obsolete searches.
