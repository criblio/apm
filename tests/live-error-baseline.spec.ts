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
