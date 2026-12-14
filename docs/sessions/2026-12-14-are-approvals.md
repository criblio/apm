# Review a Search and resume the investigation

APM 0.20.11 restores the setup switch and left session picker. The installation
starts with browser Copilot. Open **Configuration → Setup → Server-side
investigations** and confirm the change to make Server the default. The
previous provider's opt-in is ignored. No alert triggers are installed.

![Confirmation before changing the shared setting](screenshots/2026-12-14-are-approvals/setup.png)

## A paused investigation

Open **Investigate**. Select the old session by time in **Recent sessions**
or submit one question. Review the dataset, time bounds and exact KQL.
**Approve once** authorizes a single Search. **Reject** declines it.
A failure to confirm a decision offers a read-only status check. Only
a pending request that passes the scope checks can be approved.

![Individual job review and left session picker with simulated data](screenshots/2026-12-14-are-approvals/review.png)

The picker filters dates, statuses and titles from sessions opened
during this visit. The Leader returns time and status without titles,
and returned both test sessions even when asked for one. APM pages
the returned list locally. It avoids fetching unrelated transcripts.
On narrow screens, expand the picker above the report.

![Completed example on a narrow screen in dark mode](screenshots/2026-12-14-are-approvals/report.png)

## Validation and limits

- A single staging question using the embedded 0.20.10 agent requested
  a one-minute count. The dataset read succeeded. ARE held the Search
  job in ask mode. A single explicit approval returned HTTP 200. The agent
  completed six turns and reported evidence. The new parser read the
  completed session without another model run.
- The shell client and a separate browser capture confirmed the decision
  contract. The response stores the outcome in status and audit metadata
  in decision. The inbox sequence advances when a decision arrives.
- Browser fixtures exercise the shared configuration, alert drafts,
  filters, keyboard operation, approval, rejection and lost responses.
  Existing automated evaluations explicitly choose browser Copilot.
- The deployment preview showed 34 unchanged searches and current
  acceleration. The two policy files match the 0.20.10 package.
- Rejection and lost-response recovery were tested with simulated
  responses. No real deletion, approval-mode change or automatic
  investigation was requested. Each session still covers one question.

See the [operator guide](../server-side-investigations.md) for the exact limits.
