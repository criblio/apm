# Restore accurate service map traffic

APM 0.22.3 changes only the query of `criblapm__metric_edge_calls`.
The scheduled job and backfill use the same query. Its interval,
population, parent join, metric name and outcome labels stay unchanged.

## What went wrong

A completed export with zero drops can still overcount. In one
five-minute window, a finished read counted 11,692 cross-service calls.
The scheduled counter stored 24,498. Replaying the original export into
an isolated staging metric produced 50,248, including 462 writes for
105 distinct minute and label combinations. Moving the bin into the
summary or suppressing intermediate statistics did not fix this. The
results are consistent with repeated partial aggregates. The exact
engine cause remains unconfirmed.

Every retained joined row already has a nonempty parent key. Counting
that condition explicitly gave exactly the same population as a finished
plain count, without repeated emissions. The five isolated comparisons
used separate metric names and a single fixed source interval per pair.
The temporary series age out with normal metrics retention.

| End of UTC window, December 19 | Minute and label keys | Source calls | Corrected calls |
| --- | ---: | ---: | ---: |
| 16:50 | 106 | 9,178 | 9,178 |
| 16:55 | 105 | 11,561 | 11,561 |
| 17:00 | 106 | 9,241 | 9,241 |
| 17:05 | 104 | 11,803 | 11,803 |
| 17:15 | 105 | 11,692 | 11,692 |

All 526 keys matched individually. Mean CPU was 3.17 seconds for the five
candidate jobs. The first 179 old scheduled jobs in the ongoing load audit
averaged 11.39 CPU seconds and accounted for 21% of all measured scheduled
CPU. These were different runs under different load. The day-long audit
pins the query text at start, so it excludes the new definition after the
upgrade. Keep the two populations separate.

## Verify

After the first complete new interval, run `npm run search:edges`.
It checks the latest completed scheduled definition, reads export statistics,
runs one private, bounded count without an export and compares the minute,
parent, child, outcome and value against stored samples. It emits totals
only. Review late arrival and ingestion gaps on a mismatch. Do not replay
an existing interval to repair additive counters. Historical intervals
can show inflated volume until they age out. Compare a fully post-upgrade
window when assessing traffic changes.
