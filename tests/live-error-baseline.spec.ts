import { expect, test } from '@playwright/test';
import { errorSamples } from './helpers/errorSamples';
import { runQuery } from './helpers/apmApp';
import { errorBaselineKql } from '../src/api/errorBaseline';
import { evaluateAlert, type Observation } from '../backend/decisions';

// Pure print inputs. No saved searches, exports, alert events or demo faults.
for (const sensitive of [false, true]) {
  test(`Cribl evaluates background noise and held references (low volume ${sensitive})`, async () => {
    test.setTimeout(180_000);
    const samples = errorSamples.map(([name, m, before, n, now]) =>
      `print label="${name}", prev_requests=${m}.0, prev_errors=${before}.0, curr_requests=${n}.0, curr_errors=${now}.0, persisted_status="ok", persisted_ref_n=0.0, persisted_ref_errors=0.0`);
    for (const state of ['pending', 'firing', 'resolving', 'ok']) {
      // The rolling lookup has absorbed the outage. Only an open episode
      // should still compare against the original 1% reference.
      samples.push(`print label="held-${state}", prev_requests=4000.0, prev_errors=400.0, curr_requests=1000.0, curr_errors=100.0, persisted_status="${state}", persisted_ref_n=4000.0, persisted_ref_errors=40.0`);
    }
    const query = `${samples.map((s,i) => i ? `| union (${s})` : s).join('\n')}
      | extend curr_error_rate=iff(curr_requests > 0, curr_errors/curr_requests, 0.0)
      ${errorBaselineKql(sensitive)}
      | project label, error_bad, error_ref_errors`;
    const rows = await runQuery(query, '-1m', 'now');
    const byName = new Map(rows.map(row => [row.label, row]));
    expect(byName.size).toBe(samples.length);
    for (const [name, m, before, n, now, normal, low] of errorSamples) {
      const kql = byName.get(name)?.error_bad;
      expect(kql, name).toBe(sensitive ? low : normal);
      const decision = evaluateAlert({
        kind: 'service', lowVolume: sensitive, prior: { status: 'ok', bad: 0, good: 0, fires: 0 },
        current: { requests: n, errors: now, p95Us: 0 },
        reference: { requests: m, errors: before, p95Us: 0 },
      });
      // The boolean only concerns error rate. Missing reference data
      // cannot establish full decision parity (not even recovery).
      if (!m) expect(decision, name).toBeNull();
      else expect(decision?.signal_type === 'error_rate', name).toBe(kql);
    }
    for (const state of ['pending', 'firing', 'resolving']) {
      expect(byName.get('held-' + state)).toMatchObject({ error_bad: true, error_ref_errors: 40 });
    }
    expect(byName.get('held-ok')).toMatchObject({ error_bad: false, error_ref_errors: 0 });
  });
}

test('steady noise, spike, sustained change and recovery produce one episode', async () => {
  test.setTimeout(180_000);
  const { alertStateKql } = await import('@criblio/app-utils/alert-state');
  const { ALERT_DEBOUNCE } = await import('../src/api/queries');
  // Each pair supplies the rolling reference and current errors per
  // thousand spans. The reference eventually absorbs the entire fault.
  const cycles = [
    [80, 80], [80, 150], [80, 80],
    [80, 150], [80, 150], [150, 150],
    [150, 80], [150, 80], [150, 80], [90, 90],
  ];
  let query = `print persisted_status="ok", persisted_ref_n=0.0, persisted_ref_errors=0.0,
    prev_bad=0, prev_good=0, prev_fire_count=0, prev_requests=1000.0,
    curr_requests=1000.0, transitions=""`;
  let counters: Observation['prior'] = { status: 'ok', bad: 0, good: 0, fires: 0 };
  let transitions = '';
  for (const [prior, current] of cycles) {
    const decision = evaluateAlert({
      kind: 'service', lowVolume: false, prior: counters,
      current: { requests: 1000, errors: current, p95Us: 0 },
      reference: { requests: 1000, errors: prior, p95Us: 0 },
    })!;
    transitions += (decision.event_type === 'evaluated' ? '' : decision.event_type) + '/';
    counters = { status: decision.alert_status, bad: decision.consecutive_bad, good: decision.consecutive_good,
      fires: decision.fire_count, pinned: decision.error_ref_n
        ? { requests: decision.error_ref_n, errors: decision.error_ref_errors } : undefined };
    query += `
      | extend prev_errors=${prior}.0, curr_errors=${current}.0, curr_error_rate=${current / 1000}
      ${errorBaselineKql(false)}
      | extend prev_status=persisted_status, is_bad=error_bad
      ${alertStateKql(ALERT_DEBOUNCE)}
      | extend persisted_status=alert_status, prev_bad=consecutive_bad,
               prev_good=consecutive_good, prev_fire_count=fire_count,
               persisted_ref_n=error_ref_n, persisted_ref_errors=error_ref_errors,
               transitions=strcat(transitions, transitioned_to, "/")`;
  }
  const rows = await runQuery(query + ' | project transitions, fire_count, alert_status, error_ref_n', '-1m', 'now');
  expect(rows).toEqual([expect.objectContaining({
    transitions: '////firing////resolved//', fire_count: 1, alert_status: 'ok', error_ref_n: 0,
  })]);
  expect(rows[0]).toMatchObject({ transitions, fire_count: counters.fires,
    alert_status: counters.status, error_ref_n: counters.pinned?.requests ?? 0 });
});

test('latency episodes survive a brief improvement, resolve once, and stop emitting quiet operations', async () => {
  const { alertStateKql } = await import('@criblio/app-utils/alert-state');
  const { ALERT_DEBOUNCE, healthSignalKql, operationLatencyKql } = await import('../src/api/queries');
  const cycles = [300_000, 300_000, 80_000, 300_000, 80_000, 80_000, 80_000, 80_000];
  // No dataset access or exports. The same measurements drive both rules.
  let query = `print arm="service" | union (print arm="operation")
    | extend prev_requests=1000.0, curr_requests=1000.0, prev_p95=10000.0,
      prev_p95_us=10000.0, prev_op_requests=1000.0, error_bad=false, prev_status="ok",
      prev_bad=0, prev_good=0, prev_fire_count=0, states="", transitions=""`;
  for (const latency of cycles) {
    query += `
      | extend curr_p95=${latency}.0, curr_p95_us=${latency}.0
      ${healthSignalKql}
      | extend is_bad=iff(arm=="operation", ${operationLatencyKql}, is_bad)
      ${alertStateKql(ALERT_DEBOUNCE)}
      | extend states=strcat(states, iff(arm=="operation" and not(is_bad) and prev_status=="ok", "sparse", alert_status), "/"),
               transitions=strcat(transitions, transitioned_to, "/")
      | extend prev_status=alert_status, prev_bad=consecutive_bad, prev_good=consecutive_good,
               prev_fire_count=fire_count`;
  }
  const rows = await runQuery(query + ' | project arm, states, transitions, fire_count | limit 2', '-1m', 'now', 2);
  expect(rows).toHaveLength(2);
  for (const kind of ['service', 'operation'] as const) {
    let prior: Observation['prior'] = { status: 'ok', bad: 0, good: 0, fires: 0 };
    let states = '', transitions = '';
    for (const p95Us of cycles) {
      const decision = evaluateAlert({ kind, lowVolume: false, prior,
        current: { requests: 1000, errors: 0, p95Us }, reference: { requests: 1000, errors: 0, p95Us: 10_000 } });
      states += (decision?.alert_status ?? 'sparse') + '/';
      transitions += (!decision || decision.event_type === 'evaluated' ? '' : decision.event_type) + '/';
      if (decision) prior = { status: decision.alert_status, bad: decision.consecutive_bad,
        good: decision.consecutive_good, fires: decision.fire_count };
    }
    expect(transitions).toBe('/firing/////resolved//');
    expect(prior).toMatchObject({ status: 'ok', fires: 1 });
    expect(rows.find(r => r.arm === kind)).toMatchObject({ states, transitions, fire_count: 1 });
  }
});

test('traffic, missing reference and latency gates agree with the writer on both alert arms', async () => {
  const { healthSignalKql, operationLatencyKql } = await import('../src/api/queries');
  const cases = [
    // label, previous count, current count, previous p95, current p95 (microseconds)
    ['silent', 50, 0, 1000, 0],
    ['quiet', 49, 0, 1000, 0],
    ['half', 100, 50, 1000, 1000],
    ['above-half', 100, 51, 1000, 1000],
    ['latency-before-traffic', 100, 20, 1000, 100000],
    ['below-service-volume', 99, 80, 1000, 100000],
    ['below-service-floor', 100, 100, 1000, 99999],
    ['operation-threshold', 20, 20, 1000, 250000],
    ['below-operation-volume', 19, 20, 1000, 250000],
    ['ratio-threshold', 100, 100, 100000, 300000],
    ['below-ratio', 100, 100, 100000, 299999],
    ['absent-p95', 100, 100, 0, 300000],
    ['missing-reference', 0, 100, 0, 300000],
  ] as const;
  const fixtures = cases.map(([label, m, n, prev, curr]) =>
    `print label="${label}", prev_requests=${m}.0, curr_requests=${n}.0, prev_p95=${prev}.0, curr_p95=${curr}.0, error_bad=false`);
  const query = `${fixtures.map((s, i) => i ? `| union (${s})` : s).join('\n')}
    ${healthSignalKql}
    | extend curr_p95_us=curr_p95, prev_p95_us=prev_p95, prev_op_requests=prev_requests
    | extend op_bad=${operationLatencyKql}
    | project label, signal_type, op_bad`;
  const rows = await runQuery(query, '-1m', 'now');
  const byName = new Map(rows.map(row => [row.label, row]));
  expect(byName.size).toBe(cases.length);
  for (const [label, m, n, prev, curr] of cases) {
    const observation: Observation = {
      kind: 'service', lowVolume: false, prior: { status: 'ok', bad: 0, good: 0, fires: 0 },
      current: { requests: n, errors: 0, p95Us: curr },
      reference: { requests: m, errors: 0, p95Us: prev },
    };
    const row = byName.get(label);
    const service = evaluateAlert(observation);
    if (m) expect(service?.signal_type, label).toBe(row?.signal_type);
    else {
      // The writer has no positive signal. A missing reference still cannot prove recovery.
      expect(row?.signal_type).toBe('none');
      expect(service).toBeNull();
    }
    const operation = evaluateAlert({ ...observation, kind: 'operation' });
    expect(operation?.is_bad ?? false, label).toBe(row?.op_bad);
  }
});
