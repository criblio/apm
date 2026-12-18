import { test, expect } from '@playwright/test';
import { loadEventStorage } from './helpers/eventStorage';
import { runQuery } from './helpers/apmApp';
import * as Q from '../src/api/queries';

test('live Cribl accepts the evaluator and consumers and the scheduler commits unique events', async () => {
  // The shared workspace can queue even a 24h reader behind a long scan.
  // Run the two short readers before starting the seven-day history scan.
  const timeout = 5 * 60_000;
  test.setTimeout(timeout * 3 + 180_000);
  const destination = await loadEventStorage();

  // A concurrent CI export and scheduled run can each observe the same
  // prior state. Only the installed scheduler may commit production rows.
  // Exercise all of the candidate KQL through the final projection.
  const evaluator = Q.alertEvaluator();
  const commit = '| export tee=true to search "' + destination + '"';
  expect(evaluator.endsWith(commit)).toBe(true);
  const preview = evaluator.slice(0, -commit.length);
  expect(preview).not.toMatch(/\|\s*(export|send)\b/i);
  await test.step('preview the evaluator without exporting', async () => {
    await runQuery(preview, '-15m', 'now', 200, timeout);
  });

  await test.step('read alert and deploy history', async () => {
    const [history, deploys] = await Promise.all([
      runQuery(Q.alertHistory(25), '-24h', 'now', 25, timeout),
      runQuery(Q.recentDeployEvents(25), '-24h', 'now', 25, timeout),
    ]);
    expect(Array.isArray(history)).toBe(true);
    expect(Array.isArray(deploys)).toBe(true);
  });
  await test.step('read the seven-day noise budget', async () => {
    const noise = await runQuery(Q.noiseBudgetByService(), '-7d', 'now', 200, timeout);
    expect(Array.isArray(noise)).toBe(true);
  });

  // Check the newest committed bucket, including the new reference
  // columns. Retried jobs can leave $vt_results empty, and an older
  // release's events cannot verify the installed scheduled writer.
  const durable = await runQuery(
    `dataset="${destination}"
      | where coalesce(tostring(data_datatype), tostring(datatype)) == "criblapm_alert"
      | where producer == "criblapm__home_alerts" and record_kind == "evaluation"
      | where tolong(schema_version) == 1
      | where isnull(is_canary) or tostring(is_canary) != "true"
      | where isnotnull(error_ref_n) and isnotnull(error_ref_errors)
      | where tostring(alert_id) startswith "auto:health:"
      | summarize copies=count(), newest=max(_time) by evaluation_id, event_id
      | summarize events=count(), max_copies=max(copies), last_at=max(newest) by evaluation_id
      | sort by last_at desc
      | limit 1`,
    '-20m',
    'now',
    1,
  );
  expect(Number(durable[0]?.events ?? 0)).toBeGreaterThan(0);
  expect(durable[0]?.evaluation_id).toBeTruthy();
  expect(Number(durable[0]?.max_copies)).toBe(1);
});
