import { describe, expect, it } from 'vitest';
import { historyCoverage, previewQuery, replayHistory } from '../../../eval/alertReplay';
import { assessService, benchmarkTarget, isTargetOperation, mentionsP95Pair, metricAudit, preparedReview } from '../../../eval/investigatorParity';
import { setCurrentDataset } from '@criblio/app-utils/backend-state';
import { INCIDENT_GROUPER_PRODUCER } from '../generatedEventContract';
import { alertEvaluator } from '../queries';

it('requires a complete prompt with the expected question and plan before a paid Copilot review', () => {
  const plan = { version: 'completeMinutes', queries: ['example[900s] offset 1m'] };
  const question = 'Review orders';
  const text = JSON.stringify(plan);
  const body = JSON.stringify({ messages: [{ content: question + '\n' + text }] });
  expect(preparedReview(body, question, plan)).toBe(true);
  for (const invalid of [null, body.slice(0, -1), body.replace('offset 1m', 'offset 2m'),
    JSON.stringify({ context: text, question }), JSON.stringify({ content: question })]) {
    expect(preparedReview(invalid, question, plan)).toBe(false);
  }
});

const t = 1_800_000_000;
function observation(step: number) {
  const bucket = t + step * 300;
  const evaluation_id = 'criblapm-eval:' + bucket;
  const alert_id = 'auto:health:service';
  return {
    record_kind: 'evaluation', _time: bucket + 60, svc: 'service', evaluation_id, alert_id,
    event_id: 'criblapm:alert:' + evaluation_id + ':' + alert_id,
    curr_requests: '1000', prev_requests: '1000', curr_error_rate: '0.08', prev_error_rate: '0.08',
    consecutive_bad: '0', consecutive_good: String(step + 1), fire_count: '0',
    signal_type: 'none', is_bad: 'false', alert_status: 'ok', event_type: 'evaluated',
    error_ref_n: '0', error_ref_errors: '0',
  };
}

describe('historical alert replay', () => {
  it('counts scheduled cycles at both boundaries and requires service evidence for the target', () => {
    const other = { ...observation(2), svc: 'other', alert_id: 'auto:health:other' };
    const operation = { ...observation(2), alert_id: 'auto:latency:service:request' };
    const rows = [observation(1), observation(1), operation, other, observation(3)];
    expect(historyCoverage(rows, t, t + 1500, 'service')).toEqual({ expected: 5, observed: 3, focused: 2 });
    expect(historyCoverage(rows, t + 10, t + 1410, 'service')).toEqual({ expected: 3, observed: 3, focused: 2 });
    expect(historyCoverage(rows, t + 310, t + 420, 'service')).toEqual({ expected: 0, observed: 0, focused: 0 });
  });

  it('reconstructs a pinned episode despite a changed rolling denominator and measures attachment coverage', () => {
    const first = { ...observation(1), curr_error_rate: '0.15', alert_status: 'pending',
      consecutive_bad: '1', consecutive_good: '0', error_ref_n: '1000', error_ref_errors: '80',
      signal_type: 'error_rate', is_bad: 'true' };
    const second = { ...first, _time: t + 660, evaluation_id: observation(2).evaluation_id,
      event_id: observation(2).event_id, prev_requests: '951', alert_status: 'firing',
      event_type: 'firing', fire_count: '1', consecutive_bad: '2' };
    const attachment = { record_kind: 'incident', event_type: 'attached', incident_id: 'incident', alert_event_id: second.event_id,
      services: second.svc, event_id: 'incident:attach:' + second.event_id, producer: INCIDENT_GROUPER_PRODUCER,
      author: 'system', _time: second._time };
    const history = [second, observation(0), first, attachment];
    expect(replayHistory(history, false, 'service')).toMatchObject({
      matched: 2, different: 0, fires: 1, singleLink: 1, focusSteps: 2, skipped: { seeds: 1 },
      events: [{ at: t + 360, status: 'pending' }, { at: t + 660, status: 'firing' }],
    });
    expect(replayHistory([...history, attachment], false, 'service').singleLink).toBe(0);
  });

  it('continues with its own counters after a wrong writer decision', () => {
    const history = [observation(0), { ...observation(1), consecutive_good: '50' }, observation(2)];
    expect(replayHistory(history, false, 'service')).toMatchObject({
      different: 1, fields: { consecutive_good: 1 }, matched: 1,
    });
  });

  it('scores recorded service and sparse operation latency even on the first observation', () => {
    const first = { ...observation(0), curr_p95_us: '350000', prev_p95_us: '100000',
      prior_ref_n: '0', prior_ref_errors: '0', curr_errors: '0', prev_errors: '0', low_volume: 'false',
      prev_status: 'ok', prev_bad: '0', prev_good: '0', prev_fire_count: '0',
      is_bad: 'true', signal_type: 'latency', consecutive_good: '0', consecutive_bad: '1', alert_status: 'pending' };
    const alert_id = 'auto:latency:service:request';
    const op = { ...first, alert_id, event_id: 'criblapm:alert:' + first.evaluation_id + ':' + alert_id };
    expect(replayHistory([first, op], true, 'service')).toMatchObject({
      completeInputs: 2, matched: 2, operations: 1, signals: { latency: 2 }, skipped: { seeds: 0, latency: 0 },
    });
    const recovered = { ...op, ...observation(1), alert_id, event_id: 'criblapm:alert:' + observation(1).evaluation_id + ':' + alert_id,
      prev_status: 'pending', prev_bad: '1', curr_p95_us: '0', consecutive_good: '1', signal_type: 'latency' };
    const later = { ...op, _time: t + 1260, evaluation_id: observation(4).evaluation_id,
      event_id: 'criblapm:alert:' + observation(4).evaluation_id + ':' + alert_id };
    expect(replayHistory([op, recovered, later], false, 'service')).toMatchObject({ matched: 3, skipped: { gaps: 0 } });
    expect(replayHistory([op, later], false, 'service').skipped.gaps).toBe(1);
    expect(replayHistory([op, observation(1)], false, 'service').skipped.gaps).toBe(1);
    expect(replayHistory([op, recovered, observation(2)], false, 'service').skipped.gaps).toBe(0);
    expect(replayHistory([op, { ...recovered, prev_bad: '0' }], false, 'service'))
      .toMatchObject({ matched: 1, different: 1, fields: { prior: 1 } });
    for (const patch of [{ low_volume: 'unknown' }, { curr_p95_us: undefined }, { prev_errors: '-1' }]) {
      expect(replayHistory([{ ...first, ...patch }], false, 'service').skipped.invalid).toBe(1);
    }
  });

  it('never awards credit for duplicate, nonintegral, missing, legacy latency or discontinuous observations', () => {
    for (const [field, value] of [['curr_error_rate', '0.0005'], ['curr_requests', ''], ['_time', 0]]) {
      const history = [observation(0), { ...observation(1), [field]: value }];
      expect(replayHistory(history, false, 'service')).toMatchObject({ matched: 0, skipped: { invalid: 1 } });
    }
    const history = [observation(0), observation(2), observation(2), { ...observation(3), signal_type: 'latency' }];
    expect(replayHistory(history, false, 'service')).toMatchObject({ matched: 0, skipped: { gaps: 1, latency: 1, invalid: 1 } });
    expect(replayHistory([observation(0), { ...observation(1), prev_requests: 0, prev_error_rate: 0 }], false, 'service'))
      .toMatchObject({ matched: 0, skipped: { insufficient: 1 } });
  });

  it('fails closed if the preview could send, export, change datasets or lose the retry check', () => {
    setCurrentDataset('sample');
    const query = alertEvaluator();
    const preview = previewQuery(query, 'sample');
    expect(preview).not.toMatch(/\|\s*(?:send|export)\b|where not\(is_retry\)/i);
    expect(preview).toMatch(/\| limit 1001$/);
    for (const unsafe of [query + ' | send', query.replace('| export', '| send | export'),
      query.replace('dataset="sample"', 'dataset="private"'), query.replace('not(is_retry)', 'true')]) {
      expect(() => previewQuery(unsafe, 'sample')).toThrow();
    }
  });
});

describe('paired Investigator scoring', () => {
  it('records visible p95 comparisons using distinct quantities and consistent units', () => {
    const mentions = (findings: string) => mentionsP95Pair({ findings }, 0.8951, 1.14);
    expect(mentions('p95 fell from 1.14 ms to 895 µs')).toBe(true);
    expect(mentions('Average p95 1.14 → 0.895 ms')).toBe(true);
    expect(mentionsP95Pair({ findings: 'p95 rose to 1,070.9 ms from 3.9 ms' }, 1070.92, 3.901)).toBe(true);
    expect(mentions('Average p95 1.14 → 0.895 s')).toBe(false);
    expect(mentions('p95 0.895 ms\nSpan duration 1.14 ms')).toBe(false);
    expect(mentionsP95Pair({ findings: 'p95 1.14 ms' }, 1.14, 1.14)).toBe(false);
  });

  it('counts exact metric attempts even when a retry leaves no visible result', () => {
    const path = '/m/default_search/search/query?query=x';
    const other = path + 'y';
    const turns = (...calls: string[]) => [{ transcript: [{ role: 'assistant', tool_calls: calls.map(p => ({
      function: { name: 'cribl_api', arguments: JSON.stringify({ method: 'GET', path: p }) },
    })) }] }];
    expect(metricAudit(turns(path, other), [path, other])).toEqual({ attempted: 2, unexpected: 0, missing: 0, missingReads: [] });
    expect(metricAudit(turns(path, path, '/m/default_search/search/jobs/id'), [path, other]))
      .toEqual({ attempted: 2, unexpected: 1, missing: 1, missingReads: [2] });
    expect(metricAudit(undefined, [path])).toBeUndefined();
  });
  const metrics = ['requests_total', 'op_latency_ms'].map(name => ({
    populated: true, query: 'criblapm_' + name + '{svc="payment",quantile="p95"}', text: t + ' → ' + (t + 900) + ', step 60s',
  }));
  const good = {
    metrics, partial: false, conclusion: 'DEGRADED. Investigate payment.',
    findings: 'Charge failed on 252 of 494 requests (51%) vs the preceding baseline.',
    traces: [{ spans: 40, containsOperation: true }],
  };
  const score = (input: typeof good & { headline?: string }) => assessService(input, 'fault', t, { requests: 494, errors: 252 });
  it('requires evidence of the selected service and exact operation', () => {
    const target = benchmarkTarget('ad');
    expect(isTargetOperation('example.AdService/GetAds', target)).toBe(true);
    expect(isTargetOperation('example.AdService/GetAdsExtra', target)).toBe(false);
    expect(isTargetOperation('GET /metrics', target)).toBe(false);
    const cart = benchmarkTarget('cart');
    expect(isTargetOperation('example.CartService/EmptyCart', cart)).toBe(true);
    expect(isTargetOperation('example.CartService/GetCart', cart)).toBe(false);
    expect(isTargetOperation('example.RecommendationService/ListRecommendations', benchmarkTarget('recommendation'))).toBe(true);
    expect(() => benchmarkTarget('constructor')).toThrow();
    expect(() => benchmarkTarget('unreviewed')).toThrow();
    const evaluated = { ...good, conclusion: 'DEGRADED', findings: 'GetAds had 14 failures of 365 vs a healthy baseline.',
      metrics: metrics.map(m => ({ ...m, query: m.query.replace('payment', 'ad') })) };
    const reference = { errors: 14, requests: 365 };
    expect(assessService(evaluated, 'fault', t, reference, target)).toMatchObject({ pass: true });
    expect(assessService({ ...evaluated, metrics }, 'fault', t, reference, target))
      .toMatchObject({ pass: false, requests: false, p95: false });
    expect(assessService(evaluated, 'fault', t, reference)).toMatchObject({ pass: false, operation: false });
  });
  it('requires the requested trace, trends and measured denominator with a correct judgment', () => {
    expect(score(good)).toMatchObject({ pass: true, totals: true, rate: true });
    for (const patch of [
      { conclusion: 'HEALTHY' }, { partial: true }, { truncated: true }, { traces: [{ spans: 25, containsOperation: false }] },
      { findings: 'Charge prior errors 494 at 0.252 ms.' }, { metrics: metrics.slice(1) },
      { metrics: metrics.map(m => ({ ...m, text: 'unrelated window' })) },
      { metrics: metrics.map(m => ({ ...m, text: t + ' → ' + (t + 900) })) },
    ]) expect(score({ ...good, ...patch }).pass).toBe(false);
  });
  it('distinguishes a correct headline from a missing or conflicting conclusion label', () => {
    expect(score({ ...good, headline: 'DEGRADED — orders', conclusion: 'Elevated errors' }))
      .toMatchObject({ correct: true, conclusionFormat: false, pass: false });
    expect(score({ ...good, headline: 'HEALTHY — orders' }))
      .toMatchObject({ verdict: 'conflict', correct: false, pass: false });
  });
  it('rejects a plausible healthy answer that summed the first out-of-window bucket', () => {
    const control = (n: number) => assessService({ ...good, conclusion: 'Healthy',
      findings: 'Charge had no failures in ' + n + ' requests. Stable vs baseline.' },
    'control', t, { requests: 544, errors: 0 });
    expect(control(544).pass).toBe(true);
    expect(control(562)).toMatchObject({ pass: false, correct: true, totals: false });
  });
  it('recognizes previously compared counts and rejects an unknown failure numerator', () => {
    const answer = { ...good, conclusion: 'Healthy',
      findings: 'Charge had 0/544 failures (0%) vs 0/524 previously.' };
    const reference = { requests: 544, errors: 0 };
    expect(assessService(answer, 'control', t, reference)).toMatchObject({ pass: true, baseline: true });
    expect(assessService({ ...answer, conclusion: 'Healthy. Failures unknown/544.' }, 'control', t, reference))
      .toMatchObject({ totals: false, pass: false });
  });
  it('counts a visible comparison in the Server headline and still checks the conclusion', () => {
    const answer = { ...good, findings: 'Charge had 196 failures / 462 requests.',
      headline: 'Charge had 196/462 failures versus 0/676 in the preceding window.' };
    const reference = { requests: 462, errors: 196 };
    expect(assessService(answer, 'fault', t, reference)).toMatchObject({ pass: true, baseline: true });
    expect(assessService({ ...answer, headline: undefined }, 'fault', t, reference))
      .toMatchObject({ pass: false, baseline: false });
    expect(assessService({ ...answer, conclusion: 'Investigate further' }, 'fault', t, reference).pass).toBe(false);
  });
});
