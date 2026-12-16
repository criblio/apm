# Starting fresh when the subject changes

The redacted timeline showed that the original answer stopped on turn
four. Question two arrived in the same session on turn five. Two approval
requests and their results followed, then an assistant reply on turn
thirteen. The timeline does not contain queries or report text. It
cannot establish which service the agent measured.

Previously every replacement used the existing inbox. That preserved
the earlier evidence and spent tool budget, and supplied no new service
review. The 0.20.21 client interprets the submitted message after a
confirmed stop or when a user sends a question after a report. A new
diagnosis opens a separate ARE session. A new service target gets the
same metrics comparison and representative trace instructions as a
service drill-down. The original remains accessible through Back.

![Small-screen confirmation with synthetic text](screenshots/2026-12-15-investigation-intent/choice-mobile.png)

## Controls and boundaries

The classifier sees the new message and optional current service name.
It can select a route and quote a target in the new text. It cannot
specify the dataset, credentials, queries, endpoints, time bounds, tool
permissions or executable actions. Scope is verified locally before
submitting. An unavailable or ambiguous decision leaves a choice with
the person composing the message. Queue always stays in the conversation.

![Manual choice for uncertain input](screenshots/2026-12-15-investigation-intent/scope.png)

## Validation

Local tests reconstruct the thirteen turns with synthetic messages,
exercise an interrupted switch and a switch from a completed report,
and cover an unrelated investigation, a comparison, ambiguous references,
malformed decisions, navigation, a lost creation response and a late model
response. Browser fixtures check that new queries target only the chosen
service and that old operations, incidents and signals stay behind.

The opt-in model check uses six synthetic prompts in the installed app.
It intercepts settings and ARE traffic, blocks Search requests and
simulates the destination receipts. Only Copilot classification uses
model quota. Run it after approval with the installed candidate and the
usual Playwright staging credentials.

```sh
APM_EVAL_INVESTIGATION_INTENT=1 npx playwright test tests/investigation-intent.spec.ts --workers=1 --retries=0
```

A local simulation verifies the evaluation wiring. It does not measure
live model accuracy.

## December 16 staging verification

The initial six synthetic cases reached the manual choice. Copilot returned
HTTP 200 with an in-stream validation error for a missing
`context.resources` field. The original browser mock accepted the
malformed request. Routing and the map guide now share the regular
Copilot context builder with an empty dataset list and empty files.

The first corrected request also revealed that the model could include
a surrounding noun in a service name. The tool now requests an exact
identifier. Multi-word names must be quoted, or the user chooses how to
proceed. Four diagnostic requests with the revised body successfully
handled a short name, a dotted name, a comparison and a new question.
The live test checks each outcome separately so a manual fallback does
not hide later failures.
