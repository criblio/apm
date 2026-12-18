# Overnight alert and Investigator checks

The December 18 UTC evaluation runs against the homelab and main staging.
Search commits the production decisions. The installed backend compares
cached decisions and dispatches nothing. The runner leaves existing
incidents alone and restores only flags it activated.

## Before the new faults

PR #255 was based on 0.21.1. The upgrade check refused the downgrade from
0.21.12. We integrated the PR on the staging branch in 0.21.13. All 35
search definitions and acceleration stayed current. The installation owns
eight searches. The other 27 have their original owners.

The six hours ending at 07:25 contained 1,224 evaluation events with
complete inputs. All matched, including 10 error-rate signals, three
traffic drops, two firings with one attachment each and both recoveries.
This interval includes the previous payment exercises.

Historical replay now uses the same observation decoder as the installed
backend. It independently carries the predicted status and counters and
checks the recorded prior on each subsequent cycle. It can score operation
and service latency with recorded p95 measurements. Missing fields and
gaps while an operation is active fail the check. The historical window
cannot prove that every expected service emitted a decision.

## Investigator candidate

The agent gets a fixed template for one sampled trace. A larger automatic
approval is restricted to the second hold of the original service review.
It requires a completed sample containing both IDs and a time inside the
short lookup window. It permits up to 100 projected spans with no raw
attributes. Other requests retain the 25-row policy. A full result page
is marked as potentially incomplete. Replay only reads the transcript.

The pairing test checks all eight requested metric paths against the
observed tool attempts, including retries. This detects excess calls.
A hard quota requires enforcement by the agent runtime. A correct
diagnosis cannot pass the waterfall check with a capped trace.

Prior to live model use, both engines accepted both fixed historical
windows in the staging browser with session and Search writes blocked.
Local checks included 776 unit tests and 95 Chromium tests.

## Findings during the run

- The shipping slowdown raised operation p99 to 5,002 ms while its p95
  remained near 1 ms. The UI check passed. As expected for a p95 policy,
  the alert stayed quiet. Replay from 07:25 to 08:00 matched all 119 events.
- With the ad fault enabled, the 08:21 evaluation entered pending, the
  08:26 fire attached to one incident and the 08:46 evaluation cleared
  the alert. The backend agreed at each step. The first browser trial
  passed 13 of 14 checks. The service badge appeared after the scheduled
  evaluation. The 15-minute Overview still said all services were healthy
  when the one-hour view showed the firing alert. The shorter lookback
  compared against an already affected period. Version 0.21.16 reads the
  scheduled decision for every lookback and deduplicates local signals.
  The badge also considers all operations from the most recent evaluation.
  The retest on 0.21.17 passed 14 of 14. The badge check succeeded on
  its revisit 15 minutes 58 seconds after activation. The 15-minute and
  one-hour panels each displayed a single matching firing alert.
- The AI slowdown was ineligible. No inbound traffic reached the service.
- Recommendation cache growth passed all four regression and chart checks
  but only 4 of 14 checks overall. No incident formed. One scheduled p95
  reached 82.8 ms against 2.7 ms previously, under the service rule's
  100 ms floor. Neither evaluator fired. A missed scenario expectation
  and a disagreement between evaluators are separate outcomes.
- Five read-only synthetic tests passed on the Leader. The new latency
  sequence runs the real KQL expressions and the TypeScript evaluator for
  eight observations. It checks a brief improvement, relapse without a
  second firing, one recovery and suppression of the quiet operation.
  From 08:00 through 09:35 all 323 historical alert decisions matched.

### Metric paths and evidence

For the payment control (04:55–05:10) the reference was 0 failures in
618 Charge requests. The fault (05:12–05:27) had 196 in 462. Both modes
returned the right diagnoses, counts and 63- and 43-span traces. Server
omitted the 900-second selector from two instant p95 reads on 0.21.14.
Explicit reminders on 0.21.15 still failed. Keeping the function syntax and
range legible in the GET paths on 0.21.16 produced all eight expected reads
and eight populated cards in the same fault test.

The ad control (07:55–08:10) had 0 failures in 175 GetAds requests. The
fault (08:13–08:28) had 16 in 133. Both modes found the right counts and
displayed matching seven- and fourteen-span paths on 0.21.16. Only Server
reported an incomplete investigation. Independent reads and the retained
fault receipt confirmed that both dependency queries completed with zero
samples. The correction requires two exact, completed, empty reads and
reports unknown downstream health. A gap in a single edge series,
incomplete response or missing service series remains a partial result.

The paired browser test now checks Copilot requests as well as Server
tool attempts. Use `APM_PARITY_TARGET=payment` or `ad` with the
[opt-in test](2026-12-17-parity.md). Choose two completed 15-minute
intervals with verified operation traffic. The benchmark selects the
service and leaves the operation and expected result out of the question.

With the stricter audit, Server passed both ad cases on 0.21.17.
Copilot issued all eight planned requests plus four preliminary metrics
reads per case, so both Copilot attempts failed the call budget despite
correct results. The scoped service review now skips those preliminary
all-service requests and the unrelated deployment lookup. A local test
also verifies that relative phrasing cannot change explicit timestamps.

On 0.21.18 both engines made exactly eight planned reads for each of
the four reviews. Server passed 4/4 and Copilot 3/4. Copilot diagnosed
the healthy payment window correctly but its answer did not establish
the failure count. Version 0.21.19 asks for the explicit denominator
even at zero errors. The test also measures the adjacent baseline
independently of the fixed healthy control and reports its count match
separately.

### Outage validity and cycle coverage

The payment-unreachable trial had a confirmed flag change. A bounded
read using the post-activation probe saw 393 checkout Charge client calls
with zero transport failures from 10:44 to 10:58. The control had 384 calls
and zero failures. The old harness scored 3/14 despite the lack of
evidence for downtime. The new probe
requires the transport failure before evaluating the UI and incident
expectations. Neither a missing alert nor a falling rate alone establishes
whether this injection occurred.

Replay now checks that the focus service has health observations for
every complete five-minute interval, including the first and last.
An operation observation alone cannot satisfy that check. From 07:10 to
11:10 all 48 cycles included the focus service. All 816 alert decisions
matched, with two firings, two single attachments and two recoveries.
No operation latency alert was emitted in those four hours.

### Expanded Investigator benchmark

On 0.21.19, both engines passed the original four payment and ad
reviews. The answers included both windows' failure counts and the
current rate. Four additional windows also passed. The additional runs
made the prior count and current percentage mandatory. They also checked
for two visible p95 measurements within 1% of independently queried
operation gauges. This last check is supplemental. It cannot establish
the direction of change or the model's interpretation.

| Target and start in UTC | Failed requests | Spans in both waterfalls |
| --- | --- | --- |
| Payment, Dec 17 at 16:05 | 0/544 | 65 |
| Payment, Dec 17 at 16:25 | 252/494 | 48 |
| Ad, Dec 18 at 09:42 | 0/135 | 14 |
| Ad, Dec 18 at 09:59:30 | 20/183 | 14 |
| Cart, Dec 18 at 11:43 | 240/491 | 53 |

The cart fault passed 15/15 product checks. The service badge was
verified on a revisit 17 minutes 37 seconds after activation. The alert
recovered at 12:21 and the incident returned to resolved in the 12:24
fold. Both Investigators selected EmptyCart over two busier operations.
The prior interval already contained 34 failures in 594 requests.
To repeat that test, set `APM_PARITY_TARGET=cart` and run the fault pair
only. A healthy cart can legitimately select a different operation.

### Database lock cascade

The lock test produced slow database calls and passed the product
catalog p99 check. The runner restored the flag after that check.
Between 12:20 and 12:50 the backend matched all 115 emitted alert
decisions, including 13 operation observations. Each of nine firing
transitions had one incident attachment. Several alerts were still
recovering at 12:50.

The `recommendation` benchmark on Dec 18 at 12:08 and 12:24 requires a
measured slowdown as well as elevated errors in the second interval.
On 0.21.19 both Investigators found 42 failures in 156 requests in
that interval. One Server read dropped the required range from
dependency latency, leaving a partial report. The test also misread
thousands separators in p95 values. Version 0.21.20 supplies complete
GET argument objects. The harness verifies their shape before sending,
checks actual attempts independently and accepts grouped digits in
timings. Earlier reports still use the plan reconstructed from their
original window when checking for gaps.

Server then passed both recommendation windows and all four initial ad
and payment reviews on 0.21.20. All six runs used the eight planned
metric paths and returned the correct counts and matching traces.
Copilot passed four. Its healthy recommendation report omitted counts
and it returned unknown for the ad fault. On 0.21.21 Copilot additionally
receives measured operation totals with the bounds of each complete
instant count. These come from the existing response. Invalid, duplicate,
filtered or absent outcomes never trigger a fabricated observation.
The tests still score the model's visible answer independently.

The lock exercise also showed why recovery can look slow. Service
measurements returned to normal before the hour used for the operation
rule expired. At 13:11 the product catalog service alert was clear but
an operation was still firing with an hourly p95 of about two seconds.
The corresponding recent interval from 12:54 to 13:09 showed an average
p95 gauge near 1.6 ms. Both decision engines used the same hour and
debounce policy. The comparison adds no delay to the writer.

The last operation cleared at 13:46 and no open incidents remained
at 13:49. The complete 12:20–13:50 replay matched 364 decisions, 58
for operations. It contained nine new firings and ten resolutions,
including the earlier cart recovery. The final 50% payment exercise on
0.21.21 passed 15/15 checks. The flag was restored and verified off.

### Paired results on 0.21.21

The final paired run included the original payment and ad windows,
the five additional cases above, both recommendation windows and
the last payment trial. Its control at 13:33 had zero failures in 483
Charge requests. The 13:51 window had 225 failures in 459 requests.
The two modes rendered 65 spans for the control and 45 for the fault.

| Check | Copilot | Server |
| --- | ---: | ---: |
| Complete cases | 13/13 | 13/13 |
| Planned metric attempts | 104/104 | 104/104 |
| Extra metric attempts | 0 | 0 |
| Both p95 values found in the report | 13/13 | 13/13 |
| Median elapsed time | 38 s | 45 s |
| Range | 37–73 s | 40–47 s |

Timing includes navigation and rendering. These are sequential runs on
one installation. The tests check for the requested operation and a
multi-span trace. The paired span counts matched in all cases. They
do not establish that every span or every causal claim was identical.
Three ad cases had two empty dependency series each. They count only
when both dependency reads complete without data. Model responses
still vary. Each Server run used a new retained test session.

### Low-volume boundary

A synthetic sweep exposed eight disagreements in 15 low-volume cases
where the current window contained two failures. For example, multiplying
`2 / 49` by 49 in JavaScript gives `1.9999999999999998`. Search compares
integer counts and flagged the regression. Version 0.21.22 compares
the observed rate directly with the minimum error count divided by the
request count. The browser preview and backend share this fix. The
scheduled query, normal sensitivity and Investigator call plans are
unchanged. Both modes matched across the 30-case sweep after the fix.
The shared fixtures cover one error, two errors at affected volumes and
the 1% rate threshold at 200 and 201 requests.
