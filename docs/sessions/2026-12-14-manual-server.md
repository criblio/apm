# Manual server investigations

Open **Investigate → Server** in Cribl APM 0.20.10. Check the dataset,
select a suggestion or type a question and press **Enter**. Each send
creates a retained Cribl agent session. Return to **Recent sessions**
and select the timestamp to reopen it. No settings change is needed.

![Server prompt and recent sessions with simulated data](screenshots/2026-12-14-manual-server/server.png)

The report includes confidence, evidence, limitations and next steps.
Browser Copilot remains the default, including investigations launched
from alerts or incidents. This change adds no automatic triggers.

![Example report in dark mode with simulated data](screenshots/2026-12-14-manual-server/report.png)

## Validation

- The 0.20.9 embedded agent completed a single synthetic question through
  the interactive test account. It reported missing scope without calling
  tools. Live Search access by the agent remains unverified.
- Two captures showed that session creation already sends the initial
  message, and that one message can span several tool turns. The UI never
  replays a POST or renders intermediate transcripts. A session with an
  approval request requires separate review.
- Local tests exercise empty, denied, interrupted and completed sessions,
  light and dark mode, keyboard submission, a narrow viewport, duplicate
  write prevention, dataset checks and bounded reads.
- The dry run showed an upgrade from 0.20.9 with 34 unchanged searches
  and current acceleration. Agent and host policies matched the prior
  staging package byte for byte.

See the [operator guide](../server-side-investigations.md) for permissions
and scope. A server session can outlive this browser tab. Closing the page
stops polling and does not cancel or delete the conversation.
