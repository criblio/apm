# Failure scenarios — enabling demo flags and validating them in the UI

## OpenTelemetry Demo versions

These are the two Cribl-patched deployments. The links point to the upstream
flag catalogs for each application tag. The chart versions identify our
deployments. A fork can change a flag independently of either version.

| Demo app | Helm chart | Upstream flags | Coverage in this guide |
|---|---|---|---|
| [2.2.0](https://github.com/open-telemetry/opentelemetry-demo/blob/2.2.0/src/flagd/demo.flagd.json) | 0.40.9 | 15 | August 2025 base. Shared §1–12 and §15, plus legacy §13–14. |
| [3.2.0](https://github.com/open-telemetry/opentelemetry-demo/blob/3.2.0/src/flagd/demo.flagd.json) | 0.43.1 | 22 | Shared §1–12 and §15, plus [nine additions](#additions-in-320). Both legacy LLM flags were removed. |

APM can read both generations in one dataset. The harness controls one
`FLAGD_UI_URL` per run and chooses from its live catalog. When environments
share service names, use an isolated source to attribute a score to one of
them. For example, a second producer or consumer can obscure a stopped
consumer. Version numbers never select queries or turn on flags.

## Check the installed UI without injecting faults

After refreshing the host session with `npx playwright test --project=setup`,
run `npm run eval -- --surfaces` on its own. This uses the installed app and
real Search capacity. It requires no flagd URL, changes no flags, closes no
incidents and sends no Copilot prompts. The report distinguishes the local
package from the installed version verified by Configuration.

The full pass runs twelve checks sequentially. Use a workspace with recent
traces, instance identities and the APM request metrics enabled. The desktop
viewport exposes both optional list charts.

| Area | What must work |
|---|---|
| Services | Sort by Rate. Check the busiest service’s request and p95 sparklines and health filter. Open it by exact name and verify request rate, error rate, duration plots and Operations rows. |
| Service evidence | Open Dependencies, Traces, Logs and Errors. Require trace rows. Accept explicit empty states for optional evidence. A denied or failed read cannot stand in for an empty result. |
| Metrics | Follow Explore metrics and separately select the request counter from the native catalog. Verify the service filter and outcome grouping in PromQL, a plotted line and numeric latest values. |
| 3D Service Map | Select the same service in 3D. Compare health, totals and three plotted trends in the inspector and hover card. Dismiss the card, preview a neighbor when available and check the selection and Map guide. Follow Callers and Placement into a pod or host when identified, then follow View service back to the original service. A fallback view cannot pass. |

The full matrix includes these checks once, before any scenario. UI failures
set a nonzero exit code and appear separately from fault detection scores.
An explicit `--scenario` runs only its own checks. Local Chromium tests cover
the legacy Search dataset, no-data and denied states, and Kubernetes placement.

During an injected fault the harness selects the 15-minute window on Services,
Overview, Errors and the map, including when the host drops a deep link.
Error-rate scenarios require a failed trace link on the selected service
and a positive error percentage in the 3D inspector. These checks also apply
to the explicit AI loop and cache memory exercises when exposure is proven.
Alert, issue and incident checks match service fields exactly. Search evidence
checks run one at a time on a shared clock so a single missed alert cannot
extend a live fault by the sum of all four polling windows. Each projection
receives at least one read.

The Alerts page and latest state checks count Pending or Firing as active.
Only a fresh firing event can pass the alert history check. A transient
Pending followed by recovery can therefore pass the active check and
fail the firing and incident checks. Investigator uses a pattern match
on the final conclusion. Treat this as a screening check and verify the
cause against the underlying telemetry.

The first UI sample can precede a scheduled evaluation. After a matching
post-activation firing event, the runner revisits a missed issue, active
alert or service badge once. If both a new incident event and a fresh
incident state row exist, it also retries a missing incident row once
before opening the drill-in. The report identifies late detections and
the time from activation. Navigation failures and unrelated evidence
remain failed. Interrupting a cooldown preserves completed checks after
verified restoration. Wait for the remaining cooldown before resuming.
If an instant query confirms metric overflow before the grouped histogram
has a numeric row, the harness revisits that metric once after cooldown.
It preserves the service and grouping, records the delay and never
extends the injection for this check.

## Environment inventory

Use `npm run --silent eval -- --inventory` before planning an exercise.
This mode reads APM's configured dataset, the Cribl Metrics catalog and
`GET /api/read` on the configured flagd UI. It performs no flag writes,
browser actions or incident closures. The JSON includes service and inbound
span counts, session coverage, observed edges, sampled attribute names,
metric names, candidate roles, flag variants and scenario availability.
Check `partial` for unavailable sources. Without flagd, the telemetry
inventory is still useful. Treat the output as internal operational metadata.

The inventory uses a 15-minute Search window. Metric metadata can include
inactive series. A full run checks live flags and inbound traffic again
before each injection. Unavailable scenarios are unscored. An explicitly
requested unavailable case or a run with no scored cases exits nonzero.
Traffic on a service is a prerequisite, not proof a particular transaction
or fault path ran. With shared telemetry, verify the configured flagd
instance drives the traffic under test.

Run `npm run eval` only during an approved fault exercise. It changes
live flags, can affect other users and can trigger alerts and incidents.
The default matrix covers up to 13 faults on 2.2.0 or 14 on 3.2.0, plus a
passive leak observation. The harness never guesses a replacement for a
missing flag. It rechecks availability before writing, verifies activation
and restores only its own flag. Unknown flags are listed without a test.
Check `scenarios[].reason`, `explicitOnly` and `flags[].inventoryOnly` in
the inventory to understand omissions.

## Additions in 3.2.0

Two slowdowns join the default run. Five potentially disruptive tests
require explicit selection, for example `npm run eval -- --scenario kafkaConsumerDead`.
Obtain approval for the named fault and recovery before running one.
The last two entries have no activation path in the evaluation harness.

| Flag | Reviewed variant and mode | Required evidence and APM check |
|---|---|---|
| `aiSlowResponse` | `5sec`, default | Chat traces with an agent server span of at least 4.5 s. Check rising agent p99 in Services. |
| `intlShippingSlowdown` | `5sec`, default | International orders delay shipping. Require `/ship-order` requests of at least 4.5 s and rising shipping p99. Quote traffic alone cannot qualify. |
| `aiRunawayAgent` | `on`, explicit | Repeated tool calls can exhaust the agent's recursion budget. Require at least five tool executions and a failed agent request in the same trace, then check the agent error rate. |
| `productCatalogLockContention` | `on`, explicit | A shared database lock delays product reads. Look for database client spans of at least 1 s and rising product-catalog p99. |
| `valkeyMemoryPressure` | `on`, explicit | The memory limit can prevent shared cache writes. Require cache calls, a memory-pressure error and a failed cart request in the same trace, then check the cart error rate. Verify cache recovery afterward. |
| `kafkaConsumerDead` | `on`, explicit | After one minute for in-flight work, require continuing order publication and zero fraud-detection consumption. Check a falling consumer rate in Services. Check backlog recovery after restoring. |
| `cartMetricCardinalityOverflow` | `on`, explicit | High cardinality can persist beyond cleanup. Discover the cart latency metric and its service label, require fresh `otel_metric_overflow=true` evidence, then group by that label in Cribl Metrics and verify the plotted chart and numeric `true` row. Low traffic or missing overflow evidence leave this unscored. |
| `webInteractionSlowdown` | Inventory only | Needs browser interaction timing and real clicks. Browser traffic is disabled in this homelab. |
| `emitRawPii` | Excluded | Privacy exercise. Never enable it to test a failure. |

For the six trace checks, the harness samples seven minutes before a
write and waits seven minutes after activation. Each sample needs at
least three target observations. At least two matching observations
must appear after activation, with fewer than two beforehand. The consumer
test instead requires consumption before the flip and none afterward.
The cardinality test compares active series in five-minute windows.
Only aggregate evidence is returned. No prompts, tool arguments or
per-trace metric labels are needed.

Missing prerequisites or an existing fault signature skip activation.
If the effect never appears, the result is unscored and the harness
still restores the flag and waits ten minutes. A query or cleanup error
stops the run. These checks measure UI visibility after a specific signal.
They do not assert that an incident should open or authorize closure.
A broken checkout can leave order-dependent tests unscored. Ordinary
background failures do not require an error-free baseline.

For a missed comparison chip, inspect both 15-minute windows. A
ten-minute cooldown can clear the fault but still leave a previous
exercise in the comparison data. This also affects related services,
for example when fewer checkout requests reach a consumer. For a
seven-minute exercise, starting 23 minutes after the previous related
fault ended puts that fault outside both windows at the time of the
check. Keep the first result and report a separate repeat if needed.
After stopping a consumer, check both resumed consumption and falling
group lag. Turning off the flag alone cannot establish recovery.

## Prerequisites

- A running [otel-demo-criblcloud](https://github.com/criblio/otel-demo-criblcloud)
  cluster (kind, k3d, real k8s — anywhere flagd's `flagd-ui` sidecar is
  reachable)
- `FLAGD_UI_URL` env var pointing at flagd-ui. The pack ships flagd as a
  `ClusterIP` service so the simplest path is a port-forward:
  ```bash
  kubectl -n otel-demo port-forward svc/flagd 4000:4000 &
  export FLAGD_UI_URL=http://localhost:4000
  ```
  Persist `FLAGD_UI_URL` in `.env` so you don't have to re-export it
  every session
- Cribl APM app is deployed to the Cribl Cloud staging environment
  and the OTel telemetry pipeline is shipping data to the dataset selected in APM

## Helper script

```bash
# List every flag, its variants, and current state
scripts/flagd-set.sh --list

# Show which flags are currently active (non-off)
scripts/flagd-set.sh --status

# During an approved exercise, change one flag and observe the result
scripts/flagd-set.sh paymentFailure 50%

# Revert that flag before another exercise
scripts/flagd-set.sh paymentFailure off

```

The script uses Node.js 24 and the same flag selection, targeting and
read-back checks as the eval runner. Both use flagd-ui's HTTP API
(`GET $FLAGD_UI_URL/api/read` / `POST $FLAGD_UI_URL/api/write`). The
write triggers flagd's file-watch reload, so changes take effect in
under a second with no pod restart.

## Verify an error-rate episode

After an approved exercise, replay a completed window of up to six hours.
Use five-minute UTC boundaries. Include at least one steady healthy cycle
before activation and another after recovery. Choose a window inside event
retention. Use the primary as the affected application. Use the opaque
`app-<32 hexadecimal digits>` from the healthy application's monitoring URL
as the optional final argument.

```bash
node --env-file=.env --import tsx eval/replay.ts --episode "$START" "$END" "$SERVICE" "$CONTROL_APP_ID"
```

The CLI runs one private Search per event store. No fault or notification
is triggered. Expect `isolation` to be `passed` only with complete recorded
decisions and traffic on both sides, exactly one error-rate fire, one
matching attachment and a stable recovery on the primary. A control that
alerts, loses traffic or misses a cycle fails the check. Omitting the final
argument checks the primary alone and reports `untested` for isolation.
A successful exit on that single history cannot certify a pair. Verify
the notification receipt and incident state independently. See the
[recorded exercise](docs/sessions/2026-12-22-application-alert-replay.md).

## Best practices for observing a scenario

- **Wait ~2 minutes after turning on.** Telemetry needs to flow through
  the OTel Collector, into Cribl, and through the app's lookback window.
- **Use a 15-minute range** on Home and Service Detail, not the default
  1 hour. The 1h window dilutes fresh signal with baseline noise.
- **Watch the baseline delta chips** (▲/▼ pills next to rate / error rate
  / p95 / p99). They compute `current-window vs previous-window-of-same-
  length`, so the cleanest signal is when the flag was off for the whole
  previous window and is on now.
- **Restore only the flag you changed.** The automated harness checks its
  own activation and cleanup. A manual blanket reset can undo another
  operator’s changes.

## Additional Playwright catalog checks

`tests/scenarios/flagd-catalog-validation.spec.ts` checks the available
targets in §6, §7 and §14 sequentially. It looks for new
`status.code=2` spans on the expected service, using a post-flip
timestamp filter so residual errors from prior runs don't satisfy the
assertion. Run it after bumping otel-demo's upstream services to catch
regressions like "the flag's boolean check got removed from one RPC".
Per-flag budget is generous enough to accommodate Bernoulli-rate flags
(`adFailure` is 10% per request — see §6).

```bash
npx playwright test tests/scenarios/flagd-catalog-validation.spec.ts
```

The spec prints a per-flag summary with error counts and first-
observed elapsed time on exit. Treat a zero-error row or a timeout as
a prompt to verify target traffic and flag exposure. Background errors alone
can also satisfy a positive count.

---

## Scenarios

The following examples describe the original 2.2.0 deployment. Check the
live inventory first. Operation names, error propagation, latency and
the available telemetry can change even on shared flags. Use Services
for the service catalog and Service Map for the dependency graph.

### 1. `paymentFailure` — hard error injection

```bash
scripts/flagd-set.sh paymentFailure 50%
```

Variants: `off`, `10%`, `25%`, `50%`, `75%`, `90%`, `100%`.

**Signal shape.** `payment` service gRPC `Charge` calls fail N% of the
time with `status.code=2` (ERROR). The failure propagates upstream: the
`checkout` service catches the error and its `PlaceOrder` span is also
marked errored.

**Where it shows up in the UI:**
- **Home catalog**: `payment` row's error-rate cell gets a red ▲+Npp
  delta chip. `checkout` gets a smaller one (propagated). Row background
  tints to warn/critical.
- **System Architecture (graph + isometric)**: the `checkout → payment`
  edge goes red (edge-level health). Hover shows call count / error %
  / p95.
- **Service Detail (`payment`)**: Errors RED chart jumps from 0% to
  ~(2 × variant)% at the exact time the flag was flipped. Recent errors
  panel lists traces with the error message.
- **Home > Error classes** panel lists the error messages grouped by
  `(service, operation, first-line-of-message)`.
- **Logs tab**: ❌ nothing — `paymentFailure` only emits gRPC status,
  not log records.

---

### 2. `kafkaQueueProblems` — consumer lag

On 2.2.0, `on` overloads the queue and slows consumers. Look for a
long tail in fraud-detection and accounting. On 3.2.0, `1sec`, `3sec` and
`5sec` delay fraud-detection per message. The harness selects `on` if
available, otherwise `1sec`. Both catalogs use `off` for recovery.

Watch fraud-detection p99 in Services, consumer operations in slow traces
and the checkout → fraud-detection messaging edge in Service Map.
Confirm orders are flowing before drawing conclusions. The consumer can
still make progress during this test. Use `kafkaConsumerDead` to test a
complete stop.

---

### 3. `adManualGc` — bimodal GC pauses

```bash
scripts/flagd-set.sh adManualGc on
```

Variants: `off`, `on`.

Periodic manual garbage collection can stall the JVM for hundreds of
milliseconds or longer. Check the p99 increase in both Services and the
service detail header, then inspect the duration chart. Pause frequency
and request volume determine whether p50 and p95 also rise.

Open Traces on the service and look for `ad` among the participants.
Slowest trace classes groups by root operation, so a downstream pause
may appear there under the caller. Use runtime evidence to confirm the
cause before attributing a slow request to garbage collection.

---

### 4. `loadGeneratorFloodHomepage` — traffic surge

```bash
scripts/flagd-set.sh loadGeneratorFloodHomepage on
```

Variants: `off`, `on`.

**Signal shape.** The load-generator flips into "flood mode" and hammers
the homepage with ~100× the normal rate. Every service downstream sees
a matching spike.

**Where it shows up:**
- **Home catalog**: `frontend` and `frontend-proxy` rate columns get
  blue ▲+N% chips (neutral-color because a surge is informative, not
  inherently "bad"). Rate sparklines show a visible vertical spike at
  the right edge.
- **Service Detail (`frontend`)**: Rate chart shows the same step-up.
- **Slowest trace classes**: a new `load-generator user_flood_home`
  trace class appears (didn't exist in baseline).
- If the surge saturates anything downstream, p95/p99 deltas also fire
  on those services.

---

### 5. `cartFailure` — hard error (cart)

On 2.2.0 the harness selects `on`. On 3.2.0 the available rates are
`10%`, `25%`, `50%`, `75%`, `90%` and `100%`. The harness selects `50%`
if `on` is absent. Both catalogs use `off` for recovery.

**Signal shape.** `cart` gRPC methods throw errors. Checkout depends on
cart for fetch + clear operations, so checkout inherits the failure.

**Where it shows up:** same pattern as `paymentFailure`:
- Home catalog: cart row with red error chip
- System Architecture: upstream edges (`frontend → cart`, `checkout →
  cart`) go red
- Service Detail (`cart`): error chart spike
- Home > Error classes: cart entries with the error message

---

### 6. `adFailure` — ⚠️ 10%-rate error injection (ad)

```bash
scripts/flagd-set.sh adFailure on
```

Variants: `off`, `on`.

**Signal shape.** The ad service's `oteldemo.AdService/GetAds` gRPC
handler throws `StatusRuntimeException(UNAVAILABLE)` on approximately
**1 in 10** requests when the flag is on. The 10% rate is hard-coded
in [AdService.java](https://github.com/open-telemetry/opentelemetry-demo/blob/main/src/ad/src/main/java/oteldemo/AdService.java)
(`if (ffClient.getBooleanValue(AD_FAILURE, ...) && random.nextInt(10) == 0)`),
so it's a fixed Bernoulli trial per request — **not** the hard-error
pattern `cartFailure` / `paymentFailure` produce. Only the top-level
`GetAds` RPC is gated by the flag; `getAdsByCategory` and
`getRandomAds` continue serving cleanly.

With baseline ad traffic of roughly 10 `GetAds`/minute, expect on
the order of 1 error span per minute while the flag is on. A 15-
second window has ~80% chance of zero errors by pure variance —
observe over 2+ minutes when diagnosing, and poll rather than
sample when asserting in a test.

**Where it shows up:**
- **Home catalog**: `ad` row's error-rate cell gets a small chip
  (error rate ≤1% over the default window). Much subtler than the
  hard-error scenarios because the rate itself is low.
- **System Architecture**: the `frontend → ad` edge picks up a
  trickle of errored calls; whether it tints red depends on the
  graph's health thresholds.
- **Service Detail (`ad`)**: Errors chart shows a small but
  persistent error rate after the flag is on.
- **Home > Error classes**: `ad` / `GetAds` entries appear with
  the `UNAVAILABLE` status message.

**Limitation.** The signal-to-noise is low because only 10% of one
operation fails. Useful for testing the "small chronic failure"
case but not a strong demo of "service is broken". Documented as
⚠️ here so the flag's name (`adFailure`) is not read as implying
the same shape as `cartFailure`. Spotted via
`tests/scenarios/flagd-catalog-validation.spec.ts`.

---

### 7. `productCatalogFailure` — targeted product error

```bash
scripts/flagd-set.sh productCatalogFailure on
```

Variants: `off`, `on`.

One product is affected. The [2.2.0 service](https://github.com/open-telemetry/opentelemetry-demo/blob/2.2.0/src/product-catalog/main.go#L409-L415)
selects the product in application code. The [3.2.0 flag catalog](https://github.com/open-telemetry/opentelemetry-demo/blob/3.2.0/src/flagd/demo.flagd.json#L178-L200)
has an explicit condition on the product ID. Both branches start off.
Changing only the default leaves all requests healthy.

The helper changes just the matching branch when it recognizes this
condition. It keeps the product, fallback and default intact, verifies
the write and refuses unfamiliar rules. Use `--status` to check the
branch. A targeted run ends by returning that branch to off.

Require fresh server failures with the legacy flag message or the
[3.2.0 simulated block read error](https://github.com/open-telemetry/opentelemetry-demo/blob/3.2.0/src/product-catalog/main.go#L366-L379).
Ordinary missing products and unrelated query failures are insufficient.
Check Error classes, the service's failed traces and the map for the
affected window. A service-wide alert also depends on the affected
product's share of traffic.

---

### 8. `recommendationCacheFailure` — cache growth

```bash
scripts/flagd-set.sh recommendationCacheFailure on
```

Variants: `off`, `on`.

The [demo describes this flag](https://opentelemetry.io/docs/demo/feature-flags/)
as exponential cache growth. Requests can slow down while continuing to
succeed. Compare the recommendation row in Services with the previous
15 minutes. The harness samples after 12 minutes, before the comparison
window contains the fault. It requires an increase in p95 or error rate,
both plots on Service Detail, and a measured p95 in the 3D map. A rising
comparison chip alone does not establish an alert. Check the firing event
and the incident separately.

---

### 9. `paymentUnreachable` — hard downtime

```bash
scripts/flagd-set.sh paymentUnreachable on
```

Variants: `off`, `on`.

The [checkout implementation](https://github.com/open-telemetry/opentelemetry-demo/blob/3.2.0/src/checkout/main.go#L464-L479)
redirects the Charge call to an invalid address. Check telemetry before
scoring. The harness requires at least three checkout Charge client spans
and two new errors with the bad target or gRPC UNAVAILABLE. A flag change
with successful calls leaves this exercise unscored.

Look for failing calls from checkout to payment and a falling payment
request rate. When the whole window has passed without traffic, a
previously busy payment service should remain reachable as Silent in
Services. Check the alert badge even when there are no request samples.
An idle streaming connection can outlive the outage. The evaluator uses
the same duration filter for request counts, presence and fleet size.
The map edge may disappear when no current spans connect the services.

---

### 10. `adHighCpu` — sustained CPU saturation

```bash
scripts/flagd-set.sh adHighCpu on
```

Variants: `off`, `on`.

This flag consumes CPU continuously. Check the service's runtime CPU
metrics against the preceding window. Available headroom affects how
much latency changes.

- Services must show **both p95 and p99 increases** on the `ad` row.
  The checks use the product's comparison with the previous window.
  A fast service can double its latency and still be under 3 ms.
- Service details must plot request duration. Inspect p50 as well as
  the tail to distinguish a broad slowdown from intermittent pauses.

---

### 11. `emailMemoryLeak` — gradual memory pressure

```bash
scripts/flagd-set.sh emailMemoryLeak 100x
```

Variants: `off`, `1x`, `10x`, `100x`, `1000x`, `10000x`. Higher is faster.

Check duration and error charts on email, then compare individual
instances where the service supplies instance identifiers. Use runtime
memory and restart evidence when available. Request volume and memory
limits affect whether this exercise produces a restart.

The harness keeps the incident expectation visible. A rising p95 chip can
appear well before an alert qualifies. The service latency rule requires
at least 100 ms and three times the baseline, sufficient traffic and two
bad evaluations. Check for a traffic loss or silence separately. Report
subthreshold drift as such when reviewing a missed incident.

---

### 12. `failedReadinessProbe` — k8s-level outage

```bash
scripts/flagd-set.sh failedReadinessProbe on
```

Variants: `off`, `on`.

This [Kubernetes exercise](https://opentelemetry.io/docs/demo/feature-flags/)
targets cart readiness. Check that the deployment probes the affected
health endpoint. Established connections can keep working.

The harness checks checkout client calls to cart using the RPC service
or peer address. It needs at least three calls in each sample and at
least two failed calls after activation. A pre-existing failure signature
skips injection. Continued successful calls leave the case unscored.

Look for failed requests on checkout in Services and the 3D map. Error
classes can show connection failures on the caller. Confirm readiness
with Kubernetes events or kubelet logs if available.

---

### 13. Legacy `llmInaccurateResponse` — semantic bug (no telemetry)

```bash
scripts/flagd-set.sh llmInaccurateResponse on
```

**Signal shape.** The AI product-assistant returns a **wrong answer**
for one specific product (`L9ECAV7KIM`). No error in telemetry. No
latency change. Only visible by reading the response body.

**Where it shows up:**
- ❌ **Nowhere.** This is a known blind spot — a generic APM can't
  detect semantic correctness. It would require either (a) a known-
  answer test in the demo or (b) content search on span attributes,
  which we don't currently offer. Documented as a limitation, not
  a target.

---

### 14. Legacy `llmRateLimitError` — LLM rate limit

```bash
scripts/flagd-set.sh llmRateLimitError on
```

**Signal shape.** LLM endpoint returns rate-limit errors intermittently.
Shows up as normal span errors on the `product-reviews` service (the
one that calls the LLM).

**Where it shows up:**
- Home catalog: product-reviews error chip.
- Error classes: rate-limit error messages.
- Same pattern as any other hard-error scenario.

---

### 15. `imageSlowLoad` — ⚠️ client-side only, invisible to backend APM

```bash
scripts/flagd-set.sh imageSlowLoad 10sec
```

Variants: `off`, `5sec`, `10sec`.

**Signal shape.** This is a **client-side (browser) delay** in the
Next.js frontend's image loading code. It does NOT produce a backend
span with high duration. We confirmed this against the `frontend` and
`frontend-proxy` services — top p95 stays under 400ms regardless of
the flag state.

**Where it shows up:**
- ❌ **Nowhere in a backend APM.** You would need Real User Monitoring
  (RUM) or synthetic browser monitoring to catch this. Documented as
  a limitation of the scenario, not the app.

---

## Quick reference: which scenarios exercise which feature

| Feature | Best scenario to demo it |
|---|---|
| Baseline delta chips (error rate) | `paymentFailure 50%` |
| Baseline delta chips (p95 latency) | `adHighCpu` |
| Baseline delta chips (rate) | `loadGeneratorFloodHomepage` |
| Baseline delta chips (**p99**, bimodal) | `adManualGc` |
| Edge-level health on graph | `paymentFailure` or `paymentUnreachable` |
| Messaging edges | `kafkaQueueProblems` |
| Ghost nodes + rate-drop chip | `paymentUnreachable` |
| Root-cause hint | `cartFailure` |
| Log Explorer | `failedReadinessProbe` (if k8s events are in the dataset) |
| Error classes grouping | `productCatalogFailure` |
| Slowest trace classes | `kafkaQueueProblems` |
| Sortable Top Operations by p95 | `adHighCpu` |
| Agent response latency | `aiSlowResponse` |
| Order processing delay | `intlShippingSlowdown` |
| Consumer traffic drop | `kafkaConsumerDead` |
| Metric overflow dimension | `cartMetricCardinalityOverflow` |
