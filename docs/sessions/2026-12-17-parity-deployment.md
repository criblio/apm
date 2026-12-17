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

## Installed 0.21.2

[CI passed](https://github.com/criblio/apm/actions/runs/50159707944).
On 17 December UTC the first scheduled invocation at 21:22 preceded the
first populated projection and returned `invalid`. The 21:25 projection
finished in 24 seconds. Its 55 rows covered 17 alerts from 21:21,
20 memberships from 21:24 and 18 edges. All 17 decisions matched. Six
of seven incidents matched. One closed incident lacked a member health
row. There were no fresh fires to assess attachment.

At 21:27 the app read the saved definition successfully (200) but the
cached query GET was forbidden (403). Direct invocation reproduced the
failure. Job metadata confirmed `isPrivate: true`. The operator can read
the cache. The response gave no more specific authorization reason.
The [Search sharing guide](https://docs.cribl.io/search/sharing/) explains
how changing scheduled results access exposes subsequent results to all
Search members. The [app policy guide](https://docs.cribl.io/apps/builder-guide/)
documents exact paths and child paths. We found no documented way to
isolate just the changing job IDs with a prefix rule. Do not assume a
broader route grant overrides Search ownership.

The installed historical tests used two new Server sessions and the
same windows as the initial benchmark. Both showed the Charge span.
Both diagnosed the right condition and gave exact counts (0/544,
252/494). All four initial cases failed at least one strict check.

| Engine | Control | Fault |
|---|---|---|
| Server | 62 s, eight measurements, correct label in headline only | 47 s, seven usable measurements. The model dropped the range in the last p95 selector. The UI reported a gap. |
| Copilot | First attempt had no report after 337 s. A 44 s retry had correct counts and trace, four instant cards and no stepped charts. | 66 s, correct counts and trace, six instant cards and no stepped charts. |

## 0.21.3 follow-up

- Copilot receives the same eight measurement definitions. Server gets
  the complete encoded GET paths. The benchmark distinguishes diagnosis
  from the requested conclusion label. A contradictory label, a missing
  format, instant-only charts or incomplete evidence still fails.
- Stop the failing comparison timer. Keep the manual endpoint and the
  scheduled Search projection. The lifecycle timer and KQL writer remain
  active. Do not change permissions or publish any results.
- An authorized operator can run the same definition checks and decoder
  against the private projection using the following command.

```sh
node --env-file=.env --import tsx eval/replay.ts --cached
```

  Only counts and evaluation time leave the reader. A partial result or
  disagreement returns a nonzero status. The distinct 21:31 evaluation
  reproduced the 17/17 and 6/7 results. Never add repeated samples of
  the same evaluation to coverage. An operator result does not validate
  the identity used by a scheduled backend.
- Require a supported way for the app to read the specific private results
  before enabling the timer. Verify the actual app identity, fresh output,
  a cross-window incident attachment with real topology, stale data and
  recovery before considering a handoff. Keep only one writer.

## 0.21.3 results and 0.21.4 recovery check

[0.21.3 CI](https://github.com/criblio/apm/actions/runs/50164119821)
passed. The Leader reported two endpoints and one lifecycle timer.
There were no changes to permissions, 35 saved searches or acceleration.
Three distinct operator replays (21:21, 21:31 and 21:36 evaluations)
matched all 51 emitted alert rows, with six of seven incidents
comparable each time. These were quiet cycles.

All four blocked routing checks passed. The subsequent live benchmark
passed three of four cases under the original strict criteria. Both
engines got the correct verdict, operation, counts, comparison, request
and p95 trends and representative Charge span in both windows.

| Engine | Window (UTC) | Charge failures / requests | Usable metric cards | Spans shown | Elapsed | Strict result |
|---|---|---|---|---|---|---|
| Copilot | 16:05–16:20 | 0 / 544 | 8/8 | 32 | 63 s | Pass |
| Server | 16:05–16:20 | 0 / 544 | 6/8 | 25 | 47 s | Partial |
| Copilot | 16:25–16:40 | 252 / 494 | 8/8 | 28 | 57 s | Pass |
| Server | 16:25–16:40 | 252 / 494 | 8/8 | 25 | 47 s | Pass |

The Server control omitted the range in both instant p95 selectors
despite receiving fully formed paths. The report correctly flagged missing
evidence. Both Server waterfalls reached the row cap. These are individual
observations on two windows of one service. They do not establish runtime
reliability, complete traces, or a speed advantage.

On reopening the partial report, APM incorrectly suppressed **Load missing
evidence** for a malformed metrics response. Version 0.21.4 separates failed
GETs from unfinished Search submissions. It permits a user-initiated
metrics-only check after verifying the original dataset and bounds.
A failed authorization, history-only view, missing trace combined with
failed reads or unfinished job still blocks this recovery path. The agent
report remains partial. A successful browser follow-up cannot pass the
server-side evaluation. Deterministic execution of named measurements
by a trusted server tool would remove model transcription from this path.
