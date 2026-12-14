# Investigator recovery and waterfall cost

An investigation showed three distinct failures. The client rejected an
unquoted dataset before submission, a trace job finished just beyond the
48-second polling budget, and a later AI response reported a network error.
The stream error alone does not identify the failing network hop.

## Changes

- [Framework PR #124](https://github.com/criblio/cribl-search-app-framework/pull/124)
  published `@criblio/app-utils` 0.13.5. APM uses its search and metrics
  definitions. A simple leading scope matching the configured dataset is
  quoted before checking the entire read-only pipeline. Missing, computed
  and foreign dataset scopes remain blocked.
- The shared loop retries a transient network failure once within the
  same turn. It keeps completed tool messages, discards incomplete streamed
  text and excludes cancellation, HTTP failures and streams that already
  emitted tool calls or results.
- [Framework PR #125](https://github.com/criblio/cribl-search-app-framework/pull/125)
  handles the workspace hostname that the iframe proxy adds to failed
  fetches. The result card shows the executed query and time range and
  distinguishes failure from a successful empty search.
- Waterfalls look up a trace around its observed timestamps with five
  minutes of padding on either side. With no timestamp they use the
  originating search window, then the last hour if the ID is new.
  Explicit time bounds support older and unusually long traces. There
  is no automatic day-long retry. Hints last only for the current run
  and dataset. Stop and route changes can interrupt active searches.
- The waterfall uses fewer timeline labels on narrow cards and keeps
  the rightmost tick inside the header, clear of the first span.

## Evidence

Replaying the original read-only trace query with the timestamp from its
discovery result returned the same 14 span IDs. Reported logical input
fell from 189.34 GB to 0.238 GB. The first job ran for 48.22 seconds and
the bounded replay finished in 1.31 seconds including polling. Load differed
between runs, so this is a correctness and scan-size check, not a latency
guarantee.

The APM checks passed with the published package on Node 24. They covered
635 unit tests, 27 local browser tests, type checks, lint, static security,
build and archive inspection. The disconnect test simulates a broken
connection after a waterfall and verifies that the same evidence reaches
the retry without repeating either search. The staging plan found all
34 saved searches unchanged and acceleration current.

Testing inside the staging shell caught two differences from the original
local test. The proxy attached a hostname to the transport error, and the
search card still showed the agent's draft. With the 0.13.6 candidate
loaded in the host and synthetic responses, the search card showed the
corrected scope and range. A forced disconnection after the waterfall
triggered one identical request with the existing evidence, without
another search. The waterfall and new-investigation action worked in
the host. The upstream cause of the original interruption remains unknown.
