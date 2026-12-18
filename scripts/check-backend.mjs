// Exercise the actual Cribl bundles with no Node, React or browser globals.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { decisionInputs, sources } from '../src/api/decisionInputs.ts';
import manifest from '../package.json' with { type: 'json' };

const { version } = manifest;
const context = { appId: 'apm', invocationId: 'check' };
const marker = '/api/v1/kvstore/lifecycle/status';
const settings = '/api/v1/kvstore/settings/app';
const inventory = '/api/v1/m/default_search/search/saved?limit=200&offset=0';
const inputPath = '/api/v1/m/default_search/search/saved/' + decisionInputs.id;
const edgePath = '/api/v1/m/default_search/search/saved/' + sources.edges;
const resultPath = '/api/v1/m/default_search/search/query?queryId=' + decisionInputs.id + '&force=false&offset=0&limit=1001';
const alertPath = '/api/v1/m/default_search/search/saved/' + sources.alerts;
for (const event of ['status', 'upgrade', 'uninstall', 'compareDecisions', 'searchHandoff', 'evaluateAlerts']) {
  const calls = [];
  const module = { exports: {} };
  const file = 'backend-build/backend/' + event + '.js';
  runInNewContext(readFileSync(file, 'utf8'), {
    module, Response,
    fetch: async (path, options) => {
      calls.push([options?.method ?? 'GET', path]);
      if (path === marker) return Response.json({ schema: 1, version });
      if (path === settings) return Response.json({});
      if (path === inventory) return Response.json({ count: 0, totalCount: 0, offset: 0, items: [] });
      if (path === edgePath) return Response.json({ count: 1, items: [{ id: sources.edges }] });
      if (path === alertPath) return Response.json({ count: 1, items: [{ id: sources.alerts }] });
      if (path === inputPath) return Response.json({ items: [decisionInputs] });
      if (path === resultPath) {
        const now = Date.now();
        return Response.json({
          isFinished: true, offset: 0, totalEventCount: 0, persistedEventCount: 0,
          job: { id: decisionInputs.id + '.' + now + '.test', query: decisionInputs.query,
            status: 'completed', timeCreated: now, timeCompleted: now },
        });
      }
      throw new Error('Unexpected backend request');
    },
  }, { filename: file });
  const result = await module.exports.onRequest(new Request('https://example.invalid', {
    method: 'POST', body: JSON.stringify({ event, appId: context.appId, toVersion: version, version }),
  }), context);
  if (event === 'searchHandoff') {
    assert.equal(result.status, 409);
    assert.deepEqual(calls, []);
    const checked = await module.exports.onRequest(new Request('https://example.invalid', {
      method: 'POST', body: JSON.stringify({ action: 'inspect', version, id: sources.edges }),
    }), { ...context, installationId: 'test' });
    assert.equal((await checked.json()).state, 'review');
    assert.deepEqual(calls, [['GET', settings], ['GET', edgePath]]);
  } else if (event === 'evaluateAlerts') {
    assert.equal(result.status, 409);
    const scheduled = await module.exports.onRequest(new Request('https://example.invalid', {
      method: 'POST', body: JSON.stringify({ action: 'evaluate' }),
    }), { ...context, installationId: 'test' });
    assert.equal((await scheduled.json()).state, 'inactive');
    assert.deepEqual(calls, [['GET', alertPath]]);
  } else if (event === 'compareDecisions') {
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { state: 'empty' });
    assert.deepEqual(calls, [['GET', inputPath], ['GET', resultPath]]);
  } else if (event === 'uninstall') {
    assert.equal(result.status, 204);
    assert.deepEqual(calls, []);
  } else {
    assert.equal(result.status, 200);
    const { preview } = await result.json();
    assert.equal(preview.state, 'preview');
    assert.ok(preview.missing > 0);
    assert.deepEqual(calls, [marker, settings, inventory].map(path => ['GET', path]));
  }
}
