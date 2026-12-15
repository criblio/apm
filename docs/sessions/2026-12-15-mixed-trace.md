# Rendering traces with related records

The [0.20.14 CI run](https://github.com/criblio/apm/actions/runs/49430034203)
passed 685 unit tests, 66 simulated browser tests and 9 live tests. A
separate live check clicked **Investigate** on Service Detail with the
default question and a six-hour window. The agent ran the four planned
current metrics reads and both prior-window reads before KQL. It sampled
five inbound application requests in the final 15 minutes and retrieved
one of their traces. Both jobs received automatic approval.

The server returned 14 spans and four related records. The extra rows
had matching trace and span IDs but lacked names, kinds, status and
timings. The earlier renderer required every row to be a span. It
correctly marked the report Partial but left valid spans in a table.

## Verification

The 0.20.15 renderer separates these records only when the trace matches
and a complete span in the same response has that ID. It reports the count
beside the waterfall. Unknown IDs, mixed traces and partially timed spans
remain in the table. The agent instructions also require both timestamp
fields in new trace lookups before applying the row limit.

In the local browser, the saved response rendered six metrics cards,
a waterfall with 14 distinct spans and one root, a notice for four omitted
records and the original summary. Reopening it produced the same result
with Search and new session requests blocked. The agent's original
assessment and caveats remain unchanged.

The simulated images below combine an identical duplicate and an untimed
record to exercise both corrections without including live telemetry.

![Simulated waterfall in light mode](screenshots/2026-12-15-mixed-trace/light.png)
![Simulated waterfall in dark mode](screenshots/2026-12-15-mixed-trace/dark.png)
