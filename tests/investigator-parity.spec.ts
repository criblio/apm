import { test } from '@playwright/test';
import { apmFrame, gotoApm } from './helpers/apmApp';
import { DEFAULT_DATASET } from '../src/datasetDefault';
import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { createNodeMetricsTransport } from '@criblio/app-utils/provisioner';
import { metricsQueryPath, queryInstant } from '@criblio/app-utils/metrics';
import { promOpLatencyGauge, promOpReqErr } from '../src/api/metricNames';
import { metricCalls, metricReads, serviceMetricPlan } from '../src/api/serviceMetricPlan';
import { assessService, auditPaths, benchmarkTarget, isTargetOperation, mentionsP95Pair, metricAudit, preparedReview, readServiceEvidence } from '../eval/investigatorParity';

// Deliberately separate from both regular CI and the flag-changing scenario
// suite. A paid run creates ONE retained investigation for each Server case.
test.use({ trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block' });
test.describe.configure({ retries: 0 });
const mode = process.env.APM_PARITY_MODE;
const target = benchmarkTarget(process.env.APM_PARITY_TARGET);
for (const period of ['control', 'fault'] as const) {
  const start = Number(process.env['APM_PARITY_' + period.toUpperCase()]);
  for (const engine of ['Copilot', 'Server'] as const) {
    test(`${target.service} parity ${period} ${engine}`, async ({ page }) => {
      test.skip(!['dry', 'live'].includes(mode ?? '') || !start, 'Explicit opt-in and historical bounds required');
      process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
      test.setTimeout(390_000);
      if (!Number.isSafeInteger(start) || start < 1e9 || start + 900 > Date.now() / 1000) throw Error('Invalid window');
      const server = engine === 'Server';
      const earliest = String(start);
      const latest = String(start + 900);
      const question = `Investigate ${target.service} from epoch second ${earliest} to ${latest} UTC. Compare requests, errors and p95 with the preceding equal window. Show a representative application trace. Start the conclusion with HEALTHY, DEGRADED or UNKNOWN. Identify the main business operation and quantify its failures and total requests. Explain uncertainty and next steps.`;
      const seed = { service: target.service, earliest, latest, serviceReview: {}, question };
      const counts = { starts: 0, approvals: 0, modelTurns: 0, jobs: 0, blocked: 0 };
      let session: string | undefined;
      let dataset: string | undefined;
      let valid = false;
      const plan = serviceMetricPlan(target.service, earliest, latest)!;
      const calls = metricCalls(plan);
      const plannedMetrics = server ? [...calls.current.calls, ...calls.totals.calls, ...calls.baseline.calls].map(c => c.path) :
        metricReads(plan).map(read => metricsQueryPath(read.query, read));
      const browserMetrics: string[] = [];
      let audit: ReturnType<typeof metricAudit>;
      let armed = false;
      const dry = mode === 'dry';
      const measure = async (from: number) => {
        const counts = { requests: 0, errors: 0 };
        const transport = createNodeMetricsTransport(criblCredentialsFromEnv());
        const read = (query: string) => queryInstant(query, {
          // Independent reference for start-stamped minute bins. Shift the
          // evaluation time instead of using the plan's PromQL offset.
          earliest: String(from - 60), latest: String(from + 900 - 60), transport,
          signal: AbortSignal.timeout(20_000),
        });
        const series = await read(promOpReqErr('900s', target.service));
        const operations = new Set<string>();
        for (const row of series) {
          if (!isTargetOperation(row.labels.operation, target)) continue;
          operations.add(String(row.labels.operation));
          if (!['ok', 'error'].includes(String(row.labels.outcome)) || !Number.isSafeInteger(row._value) || row._value < 0) {
            throw Error('Unexpected operation series');
          }
          counts.requests += Number(row._value);
          if (row.labels.outcome === 'error') counts.errors += Number(row._value);
        }
        const p95 = (await read(promOpLatencyGauge(95, '900s', target.service)))
          .filter(row => operations.has(String(row.labels.operation)));
        if (operations.size !== 1 || p95.length !== 1 || !Number.isFinite(p95[0]._value) || p95[0]._value < 0) {
          throw Error('Missing or ambiguous operation reference');
        }
        return { ...counts, p95Ms: p95[0]._value };
      };
      const reference = dry ? undefined : await measure(start);
      const prior = dry ? undefined : await measure(start - 900);
      if (reference && prior) {
        if (!prior.requests) throw Error('No comparison traffic');
        if (!(reference.requests > 0) || (period === 'control' ? reference.errors !== 0
          : reference.errors < 3 || reference.errors / reference.requests < target.minErrorRate)) throw Error('Unverified control or fault window');
        // This benchmark measures a dependency slowdown alongside the errors.
        if (target.service === 'recommendation' && period === 'fault' &&
            !(prior.p95Ms > 0 && reference.p95Ms >= 100 && reference.p95Ms / prior.p95Ms >= 3)) {
          throw Error('Unverified operation slowdown');
        }
      }
      const root = apmFrame(page);
      // The installed app routes seeds exclusively to Server when enabled.
      // Select Copilot for this page only. Never persist preferences.
      await page.route(/\/kvstore\/settings\/app(?:\?|$)/, async route => {
        if (route.request().method() !== 'GET') return route.abort();
        const response = await route.fetch();
        const settings = await response.json();
        if (response.ok() && settings.areInvestigations === true && settings.metricsRead !== false) {
          dataset = settings.dataset || DEFAULT_DATASET;
        }
        return server ? route.fulfill({ response }) :
          route.fulfill({ response, json: { ...settings, areInvestigations: false } });
      });
      await page.route(/\/agents\/apm\/sessions(?:[/?]|$)/, async route => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        if (req.method() === 'GET' && session && path.endsWith('/sessions/' + session)) {
          const receipt = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          if (receipt.ok()) {
            const snapshot = (await receipt.json()).items?.[0];
            audit = metricAudit(snapshot?.turns, plannedMetrics);
          }
          return route.fulfill({ response: receipt });
        }
        if (req.method() === 'GET') return route.continue();
        if (armed && server && dataset && req.method() === 'POST') {
          if (path.endsWith('/sessions') && counts.starts === 0) {
            const msg = JSON.parse(req.postDataJSON().message);
            valid = msg.service === seed.service && msg.question === question && msg.datasetId === dataset &&
              msg.earliest === earliest && msg.latest === latest && !!msg.serviceReview && msg.metricPlan?.version === plan.version &&
              msg.metricPlan?.current?.calls?.length === 4 && msg.metricPlan?.totals?.calls?.length === 2 &&
              msg.metricPlan?.baseline?.calls?.length === 2;
            if (valid) {
              const proposed = [...msg.metricPlan.current.calls, ...msg.metricPlan.totals.calls, ...msg.metricPlan.baseline.calls];
              valid = proposed.every((call, i) => call?.method === 'GET' && call.path === plannedMetrics[i] &&
                Object.keys(call).length === 2);
            }
            if (valid && !dry) {
              counts.starts++;
              const receipt = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
              if (receipt.status() === 202) session = (await receipt.json()).items?.[0]?.sessionId;
              return route.fulfill({ response: receipt });
            }
          }
          // Only the app's verified one-job decisions, in this fresh session.
          if (session && path.includes('/sessions/' + session + '/approvals/') &&
              req.postDataJSON().decision === 'approve' && counts.approvals < 2) {
            counts.approvals++;
            return route.continue();
          }
        }
        counts.blocked++;
        return route.abort();
      });
      await page.route(/\/ai\/q\/agents\/local_search/, route => {
        const req = route.request();
        if (armed && !server && dataset && req.method() === 'POST') {
          if (!counts.modelTurns) valid = preparedReview(req.postData(), question, plan);
          if (valid && !dry && counts.modelTurns < 16) {
            counts.modelTurns++;
            return route.continue();
          }
        }
        counts.blocked++;
        return route.abort();
      });
      await page.route(/\/search\/(jobs|query)(?:[/?]|$)/, route => {
        const req = route.request();
        // The shell loads dashboard jobs before settings or routing are ready.
        if (dry || !armed || !dataset) return route.abort();
        if (req.method() === 'GET') {
          const url = new URL(req.url());
          const path = '/m/default_search/search/query';
          if (!server && url.pathname.endsWith(path) && url.searchParams.get('searchJobSource') === 'metrics') {
            browserMetrics.push(path + '?' + url.searchParams);
          }
          return route.continue();
        }
        if (!server && dataset && req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/jobs')
          && counts.jobs < 8) {
          counts.jobs++;
          return route.continue();
        }
        counts.blocked++;
        return route.abort();
      });
      const modelHttp: number[] = [];
      let clientErrors = 0;
      page.on('response', response => {
        if (armed && /\/ai\/q\/agents\/local_search/.test(response.url())) modelHttp.push(response.status());
      });
      page.on('pageerror', () => { if (armed) clientErrors++; });
      const began = Date.now();
      await gotoApm(page, '/compare');
      await root.getByPlaceholder('trace id').first().waitFor({ timeout: 25_000 });
      for (let i = 0; !dataset && i < 50; i++) await page.waitForTimeout(200);
      if (!dataset) throw Error('Server or metrics unavailable');
      armed = true;
      await root.locator('body').evaluate((_, seed) => {
        if (!('CRIBL_BASE_PATH' in window) || typeof window.CRIBL_BASE_PATH !== 'string') throw Error('Missing app mount');
        const base = window.CRIBL_BASE_PATH.replace(/\/$/, '');
        history.pushState({ usr: { seed }, key: 'parity', idx: (history.state?.idx ?? 0) + 1 }, '', base + '/investigate');
        window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
      }, seed);
      if (server) {
        const prompt = root.getByLabel('Server investigation question');
        await prompt.waitFor({ timeout: 25_000 });
        if (!await prompt.evaluate((e, q) => (e instanceof HTMLTextAreaElement ? e.value : e.textContent)?.includes(q), question)) {
          throw Error('Server draft did not receive the fixed question');
        }
        await prompt.press('Enter');
      }
      for (let i = 0; !valid && i < 60; i++) await page.waitForTimeout(500);
      if (dry) console.log({ period, engine, valid, settings: !!dataset, ...counts });
      if (!valid) throw Error('Unverified seed or settings');
      if (!reference || !prior) return;

      const summary = root.locator('[class$="__summaryCard"]:visible').last();
      // A failed tool card may be followed by a successful investigation.
      const terminal = root.locator('[class$="__errorBanner"]:visible').first();
      const held = root.getByRole('button', { name: /^(Run Query|Check again)$/ }).first();
      await summary.or(terminal).or(held).first().waitFor({ timeout: 320_000 }).catch(() => {});
      if (!await summary.isVisible()) {
        // Diagnose stalls without retaining prompts, telemetry or response bodies.
        const flags = await root.locator('body').evaluate(body => ({
          thinking: document.body.innerText.includes('Thinking…'),
          authFailure: /token has expired|sign in again/i.test(document.body.innerText),
          timedOut: /timed out|timeout/i.test(document.body.innerText),
          limited: /rate limit|quota|too many requests/i.test(document.body.innerText),
          network: /network error|failed to fetch/i.test(document.body.innerText),
          paused: /automatic updates paused/i.test(document.body.innerText),
          assistantMessages: body.querySelectorAll('[class$="__assistantMessage"]').length,
        }));
        console.log({ modelHttp, clientErrors, ...flags, held: await held.isVisible(), banner: await terminal.isVisible() });
      }
      const evidence = await readServiceEvidence(root, target);
      if (!server) audit = auditPaths(browserMetrics, plannedMetrics);
      const score = assessService(evidence, period, start, reference, target);
      // Check both windows separately. The previous interval may already
      // contain failures and is independent of the healthy control case.
      const priorTotals = assessService(evidence, period, start, prior, target).totals;
      const p95Pair = mentionsP95Pair(evidence, reference.p95Ms, prior.p95Ms);
      const charts = evidence.metrics.map(m => ({ scoped: m.query.includes(target.service), current: m.text.includes(earliest) && m.text.includes(latest),
        request: m.query.includes('requests_total'), p95: m.query.includes('p95'), populated: m.populated, range: m.text.includes('step ') }));
      console.log({ charts, waterfalls: evidence.traces, truncated: evidence.truncated, audit });
      console.log({ period, engine, elapsedSeconds: Math.round((Date.now() - began) / 1000), ...counts, reference,
        prior, priorTotals, p95Pair, ...score });
      if (counts.blocked || !score.pass || !score.rate || !priorTotals) throw Error('Incomplete or incorrect investigation');
      if (!audit || audit.unexpected || audit.missing || audit.attempted !== plannedMetrics.length ||
          score.metricCards !== plannedMetrics.length || ![0, 2].includes(score.emptyEdges) ||
          score.populated + score.emptyEdges !== score.metricCards) {
        throw Error('Metric attempts or results differ from the verified plan');
      }
    });
  }
}
