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

## Full eval on main staging

Revision `ee8c304` ran from 04:13 to 13:48 UTC on December 13, 2026.
The original suite returned a nonzero exit after 9h 34m. It passed 66 of
127 UI and Search checks. The mean scenario score was 0.65 and 2 of 14
scenarios passed every check. All 13 fault activations and restorations were
verified through the homelab flagd API. The other scenario was passive.

The [August evaluation](2026-08-18-incidents-p4.4-phase1.md#addendum-7-full-suite-eval-results-2026-08-20-11h27m-pack-01359)
scored 0.48, including a known history query issue. Different traffic and
harness revisions limit comparison. Cart fell from 0.95 to 0.35 and payment
failure rose from 0.65 to 0.89. Neither change establishes a code regression
or fix by itself.

Investigator matched the expected pattern in all 13 applicable scenarios.
It searches the transcript, which can include the prompt and tool output.
Treat that signal as a keyword match. A score can include Investigator credit
even when all UI and Search checks miss.

| Scenario | UI and Search | Score | Evidence |
|---|---:|---:|---|
| adFailure | 12/12 | 1.00 | All checks passed. The ad sample rose from 0 errors in 20,860 spans to 344 in 6,927. |
| adHighCpu | 2/3 | 0.77 | The old p95 selector read p99. The old p99 selector read the Requests sparkline. |
| adManualGc | 2/3 | 0.77 | The old tooltip selector missed a p99 increase. The corrected live selector found +62%. |
| cartFailure | 1/13 | 0.35 | No cart errors in the five-minute sample. A later ten-minute sample had GetCart and AddItem but no EmptyCart. |
| emailMemoryLeak | 0/12 | 0.30 | The email sample was empty. Checkout and downstream traffic were intermittent. |
| failedReadinessProbe | 4/12 | 0.53 | Checkout returned 3,388 spans with no errors in the sample. No fresh alert history or incident events matched. |
| kafkaQueueProblems | 2/3 | 0.77 | The latency delta read −100%. A visible chip alone would have passed in the wrong direction. |
| leakFingerprint | 2/3 | 0.77 | Passive observation. The raw error threshold passed, but there was no frontend alert. The prompt assumes a historical trend. |
| llmRateLimitError | 0/13 | 0.30 | Only six flagd event streams appeared in an hour of product-reviews spans. No review traffic exercised the fault. |
| loadGeneratorFloodHomepage | 0/2 | 0.00 | Both navigations failed. The installed host passed smoke tests after a fresh login. |
| paymentFailure | 11/13 | 0.89 | Fresh alert and incident checks passed. Services showed 0.00% and Errors missed payment. |
| paymentUnreachable | 7/14 | 0.65 | Rate fell 84%. The UI showed an incident but no new event or fold row matched. This immediately followed paymentFailure. |
| productCatalogFailure | 12/12 | 1.00 | All checks passed. Filtered errors rose from 1.46% before the suite to 8.62% during injection. |
| recommendationCacheFailure | 11/12 | 0.94 | The alert and incident checks passed. The error chip read zero. This scenario also exercises latency. |

## Interpreting background traffic

Before the suite the homelab was generating invalid product requests.
The baseline used APM's filtered service summary over 15 minutes. The
injection samples used five-minute windows near the end of the telemetry
wait. These are spot checks and can differ from the UI's selected time
range and cached results. Compare fresh events, service traffic, latency
and error-rate changes before attributing a detection to an injected fault.
Do not require zero background errors or suppress errors by demo service name.

The evaluator already compares error rates and latency with prior windows
and also has an absolute high-rate trigger. A steady high rate can continue
to fire. The passive leak check only asserts a fixed raw error floor and
the existence of a pod start time. It does not establish a rising trend.
Use an actual measured slope and compare filtered rates before attributing
that result to a leak.

## Harness corrections

The corrected checks match exact service names and column headers, reject
zero or delta-only error percentages, and require changes in the expected
direction. The default order separates repeated services when possible to
reduce stale alert carryover. Explicit lists preserve the requested order.
Original scores above remain unchanged.

On `f04d8fb`, the 37m 55s targeted rerun passed adHighCpu (3/3 plus
Investigator) and loadGeneratorFloodHomepage (2/2). The original flood
navigation failure did not reproduce. The corrected p99 selector also
observed the GC increase during the original run. These results are
separate from the 14-case score. The ordering change came after these runs.

All flags were off after both runs. During the final traffic check, seven
new checkout attempts all failed. Three minutes of telemetry contained
7,784 cart spans and no checkout, payment or email spans. Repeating cart
and email needs traffic that reaches those operations. No workload or
alert thresholds were changed.

### Follow-up priorities

1. Trace checkout through PlaceOrder to EmptyCart, payment and email.
   Verify product-review requests reach the LLM before another rate-limit test.
2. Compare the Services error chip with the live and scheduled alert windows
   on payment. Check for stale incident membership across the two faults.
3. Score the Investigator conclusion separately from prompt and tool text.
   Replace the passive scenario's fixed historical assertion with measured
   drift and verify that ordinary invalid requests do not count as a leak.

### Live CI timing

Two seven-day noise-budget jobs completed successfully in Search after
152.7 and 165.4 seconds. The helper had already timed out at 150 seconds.
Allow five minutes for that scan and budget the enclosing test for all
three sequential phases. Keep the same windows, assertions and default
timeout for other queries. This test-only change does not speed up the
product query.
