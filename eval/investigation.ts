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
  await submit();
  const visible = await next.waitFor({ state: 'visible', timeout }).then(() => true, () => false);
  const answer = visible ? (await next.innerText({ timeout: 2000 })).trim() : '';
  const matched = !!answer && new RegExp(pattern, 'i').test(answer);
  return { completed: !!answer, mentionsRootCause: matched, score: matched ? 1 : 0 };
}
