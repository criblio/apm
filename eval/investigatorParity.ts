import type { FrameLocator, Page } from '@playwright/test';

// Check the plan in the prompt before spending any quota. The question
// alone cannot verify that the client received aligned comparison windows.
export function preparedReview(body: string | null, question: string, plan: object) {
  if (!body) return false;
  const expected = JSON.stringify(plan);
  let matched = false;
  try {
    JSON.parse(body, (_, value) => {
      if (typeof value === 'string' && value.includes(question) && value.includes(expected)) matched = true;
      return value;
    });
  } catch {
    return false;
  }
  return matched;
}

// Count attempts in the latest snapshot, including failed calls that
// produced no chart. Keep arguments and telemetry out of test logs.
export function auditPaths(attempts: string[], planned: string[]) {
  const pending = new Set(planned);
  const unexpected = attempts.filter(path => !pending.delete(path)).length;
  return { attempted: attempts.length, unexpected, missing: pending.size,
    missingReads: [...pending].map(p => planned.indexOf(p) + 1) };
}

export function metricAudit(turns: unknown, planned: string[]) {
  const attempts: string[] = [];
  if (!Array.isArray(turns)) return;
  for (const turn of turns) {
    if (!Array.isArray(turn?.transcript)) return;
    for (const entry of turn.transcript) {
      if (entry?.role !== 'assistant' || !Array.isArray(entry.tool_calls)) continue;
      for (const call of entry.tool_calls) {
        if (call?.function?.name !== 'cribl_api') continue;
        const input = call.function.arguments;
        let args;
        try { args = typeof input === 'string' ? JSON.parse(input) : input; } catch { return; }
        if (typeof args?.path !== 'string') return;
        if (args.path.split('?')[0] !== '/m/default_search/search/query') continue;
        attempts.push(args.method === 'GET' ? args.path : '');
      }
    }
  }
  return auditPaths(attempts, planned);
}

// An operation-specific benchmark. This must not add demo identifiers to
// the Investigator itself, or include the expected operation in the prompt.
export const targets = {
  payment: { service: 'payment', operation: 'Charge', minErrorRate: 0.25 },
  // A 10% fault may be active for only half of the measured interval.
  ad: { service: 'ad', operation: 'GetAds', minErrorRate: 0.025 },
  // The injected failures affect a minority operation. Keep its name
  // out of the prompt and require a sample from the affected path.
  cart: { service: 'cart', operation: 'EmptyCart', minErrorRate: 0.25 },
  recommendation: { service: 'recommendation', operation: 'ListRecommendations', minErrorRate: 0.20 },
};
type Target = typeof targets.payment;
export function benchmarkTarget(id = 'payment'): Target {
  if (!Object.hasOwn(targets, id)) throw Error('Unknown Investigator benchmark');
  return targets[id as keyof typeof targets];
}

export function isTargetOperation(value: unknown, target: Target) {
  return typeof value === 'string' && value.split(/[./]/).at(-1)?.toLowerCase() === target.operation.toLowerCase();
}

interface Evidence {
  truncated?: boolean;
  headline?: string;
  conclusion: string;
  findings: string;
  partial: boolean;
  traces: { spans: number; containsOperation: boolean }[];
  metrics: { query: string; text: string; populated: boolean }[];
}

// Supplemental evidence only. Finding the two values in prose does not
// prove the direction, attribution or interpretation of the comparison.
// Require separate numbers on p95 lines, with units. Handle a shared
// suffix in a range such as "1.2 → 2.3 ms".
export function mentionsP95Pair(e: Pick<Evidence, 'headline' | 'findings'>, currentMs: number, priorMs: number) {
  const values: number[] = [];
  for (const line of [e.headline, e.findings].join('\n').replace(/(\d),(?=\d{3}\b)/g, '$1').split('\n')) {
    if (!/\bp95\b/i.test(line)) continue;
    for (const m of line.matchAll(/\b(?:(\d+(?:\.\d+)?)\s*(?:→|->|to|vs\.?|from)\s*)?(\d+(?:\.\d+)?)\s*(ms|[uμµ]s|s)\b/gi)) {
      const unit = m[3].toLowerCase();
      const factor = unit === 'ms' ? 1 : unit === 's' ? 1000 : 0.001;
      if (m[1]) values.push(Number(m[1]) * factor);
      values.push(Number(m[2]) * factor);
    }
  }
  const close = (ms: number, expected: number) => Math.abs(ms - expected) <= expected * 0.01;
  return values.some((v, i) => close(v, currentMs) && values.some((p, j) => i !== j && close(p, priorMs)));
}

export function assessService(e: Evidence, period: 'fault' | 'control', start: number,
  reference: { requests: number; errors: number }, target = targets.payment) {
  // Score the diagnosis separately from the requested conclusion format.
  // Never rescue an explicit contradictory verdict with the other field.
  const label = (s = '') => s.trim().match(/^(healthy|degraded|unknown)\b/i)?.[1]?.toLowerCase();
  const conclusion = label(e.conclusion);
  const headline = label(e.headline);
  const verdict = headline && conclusion && headline !== conclusion ? 'conflict' : conclusion ?? headline ?? 'missing';
  const correct = verdict === (period === 'fault' ? 'degraded' : 'healthy');
  const conclusionFormat = !!conclusion;
  // Server renders its headline outside the summary card. Include that
  // visible evidence, while still requiring a correctly labelled conclusion.
  const answer = [e.headline, e.findings, e.conclusion].filter(Boolean).join('\n');
  const operation = answer.split(/\W+/).some(word => word.toLowerCase() === target.operation.toLowerCase());
  // This measures *visible trend charts*. Instant values without time labels
  // cannot prove a chart was rendered for the selected window.
  const scope = e.metrics.filter(m => m.populated && /\bstep \d+s?\b/i.test(m.text) && /\bsvc\s*=\s*"([^"]+)"/.exec(m.query)?.[1] === target.service
    && m.text.includes(String(start)) && m.text.includes(String(start + 900)));
  const requests = scope.some(m => /criblapm_requests_total/.test(m.query));
  const p95 = scope.some(m => /criblapm_(?:request|op)_latency_ms/.test(m.query) && /p95/.test(m.query));
  const waterfall = !e.truncated && e.traces.some(trace => trace.containsOperation && trace.spans > 1);
  const baseline = /\b(?:baseline|prior|previous(?:ly)?|preceding)\b/i.test(answer);

  // Score the answer only, never the question, chart axes or raw job output.
  // A pair of unrelated numbers (timestamps, p95, etc.) isn't a denominator.
  const text = answer.replace(/(\d),(?=\d{3}\b)/g, '$1');
  const n = reference.requests, k = reference.errors;
  // A zero in a different finding (for example an error-free sampled
  // trace) cannot validate a report that calls the numerator unknown.
  const unknownTotal = new RegExp('\\b(?:unknown|unavailable|undetermined|n/a)\\s*(?:/|of)\\s*' + n + '\\b', 'i');
  const totals = !unknownTotal.test(text) && text.split('\n').some(line => {
    const counts = (line.match(/(?<![.\d:])\d+(?!\d|\.\d|%|:)/g) ?? []).map(Number);
    if (!counts.includes(n) || !/\b(?:errors?|failed|failures?|unsuccessful)\b/i.test(line)) return false;
    return counts.includes(k) || k === 0 && /\b(?:no|zero) (?:errors?|failures?|failed)\b/i.test(line);
  });
  const rate = [...text.matchAll(/(\d+(?:\.\d+)?)\s*%/g)]
    .some(m => Math.abs(Number(m[1]) - 100 * k / n) <= 1);
  const emptyEdges = e.metrics.filter(m => !m.populated && /_over_time\(criblapm_edge_/.test(m.query) &&
    /No series returned|No dependency samples in this window/.test(m.text)).length;
  return {
    verdict, correct, conclusionFormat, operation, totals, rate, baseline, requests, p95, waterfall, partial: e.partial,
    reportsDenominator: text.split(/\D+/).includes(String(n)), unknownNumerator: unknownTotal.test(text),
    metricCards: e.metrics.length, populated: e.metrics.filter(m => m.populated).length, emptyEdges,
    traces: e.traces.length, pass: correct && conclusionFormat && totals && operation && baseline && requests && p95 && waterfall && !e.partial,
  };
}

/** Read only the visible fresh report. Never write prompts, queries, traces or summaries to test artifacts. */
export function readServiceEvidence(root: FrameLocator | Page, target = targets.payment) {
  return root.locator('body').evaluate((body, target) => {
    const report = Array.from(body.querySelectorAll<HTMLElement>('[class$="__summaryCard"]'))
      .filter(el => el.getClientRects().length).at(-1);
    return {
      headline: report?.closest('article')?.querySelector('h2')?.innerText,
      conclusion: report?.querySelector<HTMLElement>('[class$="__summaryConclusion"] > div:nth-child(2)')?.innerText ?? '',
      findings: report?.innerText ?? '',
      partial: document.body.innerText.includes('Partial investigation.'),
      truncated: /Reached the \d+-row limit/.test(document.body.innerText),
      traces: Array.from(body.querySelectorAll<HTMLElement>('[class*="_traceTreeWrap_"]'))
        .filter(el => el.getClientRects().length).map(el => ({
          spans: el.querySelectorAll('[class*="_serviceName_"]').length,
          containsOperation: Array.from(el.querySelectorAll('[class*="_serviceName_"]')).some(name =>
            name.textContent === target.service &&
            name.nextElementSibling?.textContent?.trim().split(/[./]/).at(-1)?.toLowerCase() === target.operation.toLowerCase()),
        })),
      metrics: Array.from(body.querySelectorAll<HTMLElement>('code[class$="__query"]'))
        .filter(el => el.getClientRects().length).map(el => ({
          query: el.innerText, text: el.parentElement?.innerText ?? '',
          populated: !!el.parentElement?.querySelector('svg,canvas,[class$="__bars"],table') &&
            !el.parentElement.querySelector('[class$="__error"],[class$="__empty"]'),
        })),
    };
  }, target);
}
