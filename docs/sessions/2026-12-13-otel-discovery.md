# Mixed OpenTelemetry discovery

APM 0.19.9 builds on the change-based alert candidate in [#226](https://github.com/criblio/apm/pull/226).
The same dataset contained both telemetry generations during the rollout.
The app continues to query Cribl Search and Cribl Metrics. No Jaeger,
collector component, flagd or external proxy configuration is needed inside
the app.

## What changed

- Traces reads bounded, service-scoped samples of attribute names. A single
  limit and even two large windows could return only the older keys in live
  tests. For relative ranges of at least 15 minutes the app samples the first
  five minutes, the interior and the latest five minutes separately. The
  combined budget remains 5,000 spans. Empty or denied discovery retains
  conventional filters and manual entry.
- Search offers raw keys and groups of matching business keys. Spotlight
  caps automatic probes at nine. Response codes, session and user IDs, and
  prompt contents are excluded from automatic probes. Traces with no unique
  session stay separate. Session labels are local to the displayed results.
- HTTP error filtering and shortcuts handle legacy and current fields.
  Root classification uses observed attributes and span kinds. Customer
  traffic and synthetic traffic may coexist. There is no required zero-error
  baseline. Queue roles use producer and consumer kinds or messaging
  operations, with edges scoped by messaging system and destination.
- Service Map shows client-observed database peers separately from RPC
  and messaging. The Metrics browser retains different raw names. Service
  cards pick metrics that actually returned data for the service.
- The Node evaluation harness reads APM's saved dataset and live flag
  variants. Unknown flags remain unreviewed. Tests restore only the flag
  they activated. See the [inventory guide](../../FAILURE-SCENARIOS.md#environment-inventory).

## Evidence

- A 12-hour aggregate included one hour with 334,549 legacy and 537 new
  product-key observations. A coalesced field covered all 335,086 rows in
  that hour. An application-generated filter with the three discovered
  product ID keys returned five traces at a limit of five.
- The final read-only 15-minute inventory observed 18 services, 28 edges,
  363 service and attribute pairs, 1,877 workspace metric names and 22
  flags. Counts vary with the window. All sources responded. The old LLM
  test was unavailable. Cart and queue scenarios found reviewed variants
  of 50% and one second. No flags were changed.
- Local Chromium with live key samples over two hours and replayed native
  metric metadata offered a single filter covering all three product ID
  spellings and displayed both cart latency metrics. No browser errors.
- Node 24, clean npm install, 599 unit and query tests, lint, TypeScript
  including the evaluation and scenario entry points, dependency audit,
  static security scan, build, package and inspection passed. All 15
  local browser tests passed, including mixed session coverage, keyboard
  grouping, access denial and both themes.
- The initial dry run showed 19 updates and 15 unchanged searches. Dataset
  acceleration was already configured. CI upgraded staging. No demo flags were changed or incidents closed manually.
  Local archive SHA-256 is
  `ddbfc7c4c05ff45b1648f05d98964c290c4741f27336a4c5a813470d24490ce0`.

## Installed app validation

Staging 0.19.8 displayed both generations of the cart latency metric,
the five target service rows and database peers. Trace Search returned
20 traces without a grouping control. A two-minute aggregate found 209
of 210 frontend traces had one session. All 100 sampled Search rows
contained JSON strings for span attributes, resource attributes and events.
The old decoder ignored those columns. In a fresh 100-span sample the
corrected decoder recovered session groups for 11 of 11 traces. Browser
fixtures now mix native objects and JSON strings. Invalid or empty containers
leave their spans available. No session values were recorded here.

The corrected frontend requires 0.19.9 because staging skips uploads of
the same version. Its dry run left all 34 saved searches unchanged.
The initial workflow timed out on live Search reads. The PR tracks the
rerun and the corrected candidate separately.

## Evaluation coverage

The [version matrix](../../FAILURE-SCENARIOS.md#opentelemetry-demo-versions)
compares both patched demo deployments and links their upstream catalogs.
The 3.2.0 harness adds two eligible slowdowns and five explicit fault tests.
Browser-only timing and PII emission remain outside the automated suite.
All seven pre-activation checks found eligible traffic or active metrics
in a read-only homelab run. Tests simulate absent or pre-existing signals,
a query failure, flag restoration and cooldown. No new fault was activated
or scored against the live deployment. A positive baseline only establishes
that the exercise could start in that window.

## Limits and follow-up

Sampling can miss rare fields. Suffixes are discovery hints. Different
metric names stay separate to avoid mixing units. Services with identical
names share the existing aggregate views. The inventory covers one
configured flagd per run. Successful requests at one service do not prove
end-to-end completion or exposure to a particular fault. Verify these in
the target environment before using a live eval as release evidence.
The pull request tracks staging deployment and live verification.

## Validation after staging approval

1. In Traces choose a window spanning a rollout. Type a shared business
   suffix in a filter and check individual and grouped suggestions.
2. Run the grouped filter. Use Space to toggle Group by session. Verify
   the trace count stays fixed and ungrouped traces still open.
3. Search Metrics by suffix and by runtime. Compare the individual series
   and units. Open a service to check its runtime samples.
4. Open Service Map and inspect a database edge. Confirm its caller
   matches an observed client and both graph views render.
5. Compare the error filter and trace-origin evidence with fresh scheduled
   outputs. Check for regressions with ordinary background errors present.
