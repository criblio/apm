# Stop or redirect a server investigation

In **Investigations → Server**, Enter queues a follow-up. When APM can
identify the unfinished question, **Stop answer** offers to interrupt it.
With a draft, **Stop and send** offers to replace it with the new guidance.
Both require confirmation. Previously collected evidence remains visible.

## Runtime contract

The installed Cribl session client uses an empty JSON object with
`POST /agents/{agentId}/sessions/{sessionId}/cancel`. The host supplies
the app prefix. Its session reader checks the turn's `interrupted` flag.
The Leader REST catalog, published OpenAPI and earlier captures did not
include this operation. No further app or agent grants are requested.

APM checks the active question immediately before the session-wide request.
The platform could still advance between that read and the request.
APM checks again for a matching stopped answer before sending a replacement.
It never cancels a Search job or automatically repeats a stop request.

## Validation

Simulated sessions exercise confirmation and dismissal, keyboard controls,
retained evidence, a fresh answer in the same session, a finished answer,
a different active question, a lost response and denied access. The live
cancellation and resume sequence still needs a dedicated synthetic test.
Do not assume queued messages, pending approvals or running Search jobs
are cancelled along with a session turn.

![Confirmation for stopping an answer](screenshots/2026-12-15-stop-answer/stop.png)
![Confirmation with replacement guidance](screenshots/2026-12-15-stop-answer/redirect.png)
