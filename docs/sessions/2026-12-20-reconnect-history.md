# Reconnect existing APM history

A prior installation can leave schedules in Search after its shared
dataset settings disappear. The provisioning guard detected the mismatch
but its error hid the controls that could resolve it. The guard now reports
the three search IDs and their verified dataset names. Configuration can
restore the dataset pair only when the definitions agree. The operator
reviews and confirms the change to shared settings.

## Verification

- Unit coverage exercises legacy single-dataset storage, separate event
  storage, the backend publication view, missing definitions, malformed
  output names and conflicting inputs.
- Local Chromium coverage simulates a reinstall in both themes, cancellation,
  keyboard confirmation, readback and reload. It checks one settings write,
  preservation of unrelated fields and zero changes to Search. A changed
  writer, a changed setting and denied storage access all stop before writing.
  A missing write acknowledgement does not cause a second write.
- The staging dry run found 35 unchanged searches and current acceleration.
  The other workspace's actual settings and schedule ownership are unknown.

See [recovery instructions](../development.md#reconnect-existing-apm-history)
for the checks to perform before resuming provisioning.
