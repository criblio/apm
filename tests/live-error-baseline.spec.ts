import { expect, test } from '@playwright/test';
import { errorSamples } from './helpers/errorSamples';
import { runQuery } from './helpers/apmApp';
import { errorBaselineKql } from '../src/api/errorBaseline';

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
    for (const [name, , , , , normal, low] of errorSamples) {
      expect(byName.get(name)?.error_bad, name).toBe(sensitive ? low : normal);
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
  for (const [prior, current] of cycles) {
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
});
