import type { FrameLocator, Page } from 'playwright-core';
import type { InvestigatorResult } from './types.js';

// Read only the conclusion body from a newly submitted investigation.
// Findings, earlier summaries, prompts and tool output can all echo the
// scenario. Never retain the transcript in a test result.
export async function scoreInvestigation(
  root: Page | FrameLocator,
  submit: () => Promise<void>,
  pattern: string,
  timeout: number,
): Promise<InvestigatorResult> {
  const conclusions = root.locator(
    '[class$="__summaryCard"] [class$="__summaryConclusion"] > div:nth-child(2)',
  );
  const next = conclusions.nth(await conclusions.count());
  // Only a new terminal banner ends the wait. A single failed tool card
  // is recoverable and may still be followed by a valid conclusion.
  const banners = root.locator('[class$="__errorBanner"]');
  const error = banners.nth(await banners.count());
  await submit();
  try {
    await next.or(error).first().waitFor({ state: 'visible', timeout });
  } catch (err) {
    const failure = err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'read failed';
    return { completed: false, mentionsRootCause: false, score: 0, failure };
  }
  if (!await next.isVisible() && await error.isVisible()) {
    const expired = await error.getAttribute('role') === 'alert';
    return { completed: false, mentionsRootCause: false, score: 0,
      failure: expired ? 'AI session expired' : 'Investigator error' };
  }
  const answer = (await next.innerText({ timeout: 2000 })).trim();
  const matched = !!answer && new RegExp(pattern, 'i').test(answer);
  return { completed: !!answer, mentionsRootCause: matched, score: matched ? 1 : 0 };
}
