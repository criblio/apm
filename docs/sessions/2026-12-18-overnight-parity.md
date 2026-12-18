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
