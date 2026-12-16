# Follow-ups and compact request samples

APM 0.20.16 keeps a composer beneath the active server conversation.
You can add context while the agent works or ask another question after
its answer. APM keeps each report with its evidence and reopens the full
conversation from Recent sessions.

## What the agent runtime does

The supplied runtime capture confirmed the message route and receipt.
In one synthetic staging session, ARE accepted a message while working
and another after completion. It recorded one dataset verification,
three questions and three structured answers. No Search job was approved.
The current answer completed before the queued guidance took effect.
The runtime has not demonstrated interruption at a tool boundary.

APM matches each follow-up to the original dataset. It checks the saved
opt-in before sending, never starts a second session for a follow-up and
never retries an ambiguous write. Each approved tool still needs a verified
pending request. Sending another question does not reset the six-job limit.

## Validation

The conversation reader replayed all three synthetic exchanges and the
earlier service investigation with its eight evidence cards. Browser tests
cover a message during work, a repeated question after completion, delayed
visibility, a lost response, reopening after an approval, and narrow layouts.
Unit tests also check changed scope, repeated message keys and the approval
limit. Screenshots use simulated rows.

![Compact rows and composer in light mode](screenshots/2026-12-15-investigator-conversation/light.png)
![Compact rows and composer in dark mode](screenshots/2026-12-15-investigator-conversation/dark.png)

See [the operator guide](../server-side-investigations.md) for permissions,
time bounds and recovery after a lost response.
