# Choosing how to send a follow-up

In 0.20.17, pressing Enter or clicking the send arrow immediately queued a
follow-up, even while an answer was running. Only the separate stop button
offered a redirect. In 0.20.18, all three controls show the same choice
during an answer. A follow-up to a finished report still sends directly.

![The follow-up choices in dark mode](screenshots/2026-12-15-follow-up-choice/choice.png)

**Keep editing** and Escape retain the draft. **Queue message** lets the
agent finish. **Stop and send** becomes available once Cribl identifies an
unfinished question. APM checks the question again before requesting a stop
and waits for a matching interruption before submitting the replacement.

The confirmation stays in the composer so session navigation remains
available. **Stop waiting** and the 15-second deadline end the local wait.
If the server already received a request, it may still act. Use **Check
session** before sending again. APM never resubmits automatically.

![The same choice on a narrow screen](screenshots/2026-12-15-follow-up-choice/mobile.png)

## Verification

Chromium with simulated sessions reproduced the previous dialog blocking
navigation during a stalled cancellation. Tests cover a message before the
first settled turn, both send controls, explicit queueing, confirmation,
dismissal, late replies, timeout, draft retention and session recovery.
The separate browser-wide hang reported after queueing was not reproduced.
Live interruption still requires a deliberate test on a disposable session.
