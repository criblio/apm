# Server investigation links and activity

APM 0.20.20 gives each server investigation a route. The session picker,
a new question and a service drill-down all select the same URL. Browser
Back and reload restore history without replaying the question. The
composer is available as soon as the conversation is verified.

![Reopened synthetic investigation in light mode](screenshots/2026-12-15-investigation-links/linked-light.png)

## Polling and permissions

The latest turn's commit time matters even in an older conversation.
A finished report opens with a single read. For recent unfinished
sessions, the delay doubles from two seconds through 32 seconds.
A new turn resets the delay. Unchanged history stops polling after
five retries. A new question starts the ordinary answer loop.

Opening a URL does not decide an outstanding Search. The picker retains
automatic decisions for eligible Searches. A link identifies a session
and grants no additional permissions. The test account's list did not
include the reported user conversation. The exact scope of access by ID
across accounts remains unverified.

![Reopened synthetic investigation in dark mode](screenshots/2026-12-15-investigation-links/linked-dark.png)

## Interruption checks

One staging conversation used synthetic input and one dataset metadata
read. The first turn had an unfinished question and a tool result. The
second turn was interrupted with an empty transcript and the same inbox
sequence. The replacement and then a follow-up each received an answer,
advancing the sequence from one to two to three. No Search ran.
This did not reproduce the reported failure. **Copy diagnostics** exposes
the event order and flags for comparison without exposing the messages.

Browser fixtures cover both stopping and redirecting, reopening the
report, submitting another message, clipboard failure, disabled settings,
denied access and navigation. The local preview supplies the same base
URI behavior observed in the installed shell for nested URLs. Screenshots
use simulated evidence.
