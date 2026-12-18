import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { compareCached, compareResult, onRequest } from '../../../backend/compareDecisions';
import { compareDecisions } from '../../../backend/compare';
import { correlateFire, evaluateAlert, foldIncident, type MemberState, type Observation } from '../../../backend/decisions';
import { decisionInputs, maxRows, sources } from '../decisionInputs';
import { getProvisioningPlan } from '../provisionedSearches';
import { setCurrentDataset } from '@criblio/app-utils/backend-state';
import { errorSamples } from '../../../tests/helpers/errorSamples';

const t = 1_800_000_000;
const now = (t + 360) * 1000;
const run = (source: string, seconds: number) => ({
  source_job: source, source_run: source + '.' + (t + seconds) * 1000 + '.run',
});
const service = 'orders.worker';
const evaluation = 'criblapm-eval:' + t;
const fire = {
  ...run(sources.alerts, 0), source_time: t, svc: service,
  evaluation_id: evaluation, alert_id: 'auto:health:' + service,
  event_id: 'criblapm:alert:' + evaluation + ':auto:health:' + service,
  curr_requests: 1000, curr_errors: 150, curr_p95_us: 1200,
  prev_requests: 1000, prev_errors: 80, prev_p95_us: 1000, low_volume: false,
  prev_status: 'pending', prev_bad: 1, prev_good: 0, prev_fire_count: 0,
  prior_ref_n: 1000, prior_ref_errors: 80, error_ref_n: 1000, error_ref_errors: 80,
  is_bad: true, signal_type: 'error_rate', event_type: 'firing',
  alert_status: 'firing', consecutive_bad: 2, consecutive_good: 0, fire_count: 1,
};
const previous = {
  ...run(sources.members, -120), svc: service, incident_id: 'inc:earlier',
  opened_at: t - 5000, last_fire_at: t - 4000, status: 'resolved', severity: 'sev4',
  o_status: '', o_status_time: 0, o_severity: '',
};
const attached = {
  ...run(sources.attachments, 120), alert_event_id: fire.event_id,
  incident_id: previous.incident_id, event_type: 'attached',
};
const current = { ...previous, ...run(sources.members, 180), last_fire_at: t, status: 'open' };
const edge = { ...run(sources.edges, -60), parent: 'upstream', child: service };
const rows = [previous, edge, fire, attached, current];
const input = (patch: Partial<Observation> = {}): Observation => ({
  current: { requests: 1000, errors: 150, p95Us: 1100 },
  reference: { requests: 1000, errors: 80, p95Us: 1000 },
  kind: 'service', lowVolume: false, prior: { status: 'ok', bad: 0, good: 0, fires: 0 },
  ...patch,
});

describe('backend decisions from observations', () => {
  it('replays the same noise controls as Services at both sensitivity levels', () => {
    for (const [label, m, prior, n, errors, normal, thin] of errorSamples) {
      for (const lowVolume of [true, false]) {
        const out = evaluateAlert(input({
          lowVolume, reference: { requests: m, errors: prior, p95Us: 1000 },
          current: { requests: n, errors, p95Us: 1000 },
        }));
        expect(out?.signal_type === 'error_rate', label).toBe(lowVolume ? thin : normal);
      }
    }
  });

  it('pins the pre-outage baseline and walks one fire and one resolution', () => {
    let observation = input();
    const transitions: string[] = [];
    for (const errors of [150, 150, 150, 80, 80, 80]) {
      const d = evaluateAlert({ ...observation, current: { ...observation.current, errors } })!;
      transitions.push(d.event_type);
      expect(d.error_ref_errors).toBe(80);
      observation = input({
        reference: { requests: 1000, errors: 150, p95Us: 1000 },
        prior: { status: d.alert_status, good: d.consecutive_good, bad: d.consecutive_bad,
          fires: d.fire_count, pinned: { requests: d.error_ref_n, errors: d.error_ref_errors } },
      });
    }
    expect(transitions).toEqual(['evaluated', 'firing', 'evaluated', 'evaluated', 'evaluated', 'resolved']);
    expect(observation.prior).toMatchObject({ status: 'ok', fires: 1 });
  });

  it('distinguishes service silence, traffic, latency and operation recovery', () => {
    const check = (requests: number, p95Us: number) =>
      evaluateAlert(input({ current: { requests, errors: 0, p95Us } }))?.signal_type;
    expect(check(0, 0)).toBe('silent');
    expect(check(500, 1000)).toBe('traffic_drop');
    expect(check(501, 1000)).toBe('none');
    expect(check(501, 100_000)).toBe('latency');
    expect(evaluateAlert(input({ kind: 'operation', current: { requests: 42, errors: 0, p95Us: 250_000 } })))
      .toMatchObject({ alert_status: 'pending', is_bad: true });
    expect(evaluateAlert(input({ kind: 'operation', prior: { status: 'resolving', good: 2, bad: 0, fires: 1 },
      reference: { requests: 0, errors: 0, p95Us: 0 }, current: { requests: 0, errors: 0, p95Us: 0 } })))
      .toMatchObject({ alert_status: 'ok', event_type: 'resolved', signal_type: 'latency' });
    expect(evaluateAlert(input({ reference: { requests: 0, errors: 0, p95Us: 0 } }))).toBeNull();
  });

  const member: MemberState = {
    id: 'inc:young', service: 'upstream', status: 'open', opened: t - 500,
    lastFire: t - 400, severity: 'sev4', overrideTime: 0,
  };
  it('limits adjacency by time and status and gives direct membership priority', () => {
    const other = { ...member, service, id: 'inc:direct', status: 'resolved' as const };
    const decide = (members: MemberState[]) => correlateFire(service, t + 12, t + 30, members, new Set(['upstream']));
    expect(decide([member])).toBe(member.id);
    expect(decide([member, other])).toBe(other.id);
    expect(decide([other, { ...other, id: 'conflict' }])).toBeNull();
    expect(decide([{ ...member, opened: t - 3601 }])).toBe('inc:' + t);
    expect(decide([{ ...member, status: 'resolved' }])).toBe('inc:' + t);
    expect(decide([{ ...other, status: 'closed' }])).toBe('inc:' + t);
  });

  it('honors human overrides, refires, quiet periods and missing members', () => {
    const active = new Map([['upstream', false], [service, true]]);
    const closed = { ...member, override: 'closed' as const, overrideTime: t - 10 };
    expect(foldIncident([closed], active, t)?.status).toBe('closed');
    expect(foldIncident([{ ...closed, lastFire: t }], active, t)?.status).toBe('open');
    expect(foldIncident([{ ...member, override: 'identified', overrideTime: t, severityOverride: 'sev1' }], active, t))
      .toEqual({ status: 'identified', severity: 'sev1' });
    expect(foldIncident([member], active, t + 201)?.status).toBe('resolved');
    expect(foldIncident([member], active, t + 86400)?.status).toBe('closed');
    expect(foldIncident([member, { ...member, service }], active, t + 800))
      .toEqual({ status: 'open', severity: 'sev3' });
    expect(foldIncident([member], new Map(), t)).toBeNull();
  });
});

function ndjson(data: unknown[] = rows, overrides = {}) {
  return [{ isFinished: true, totalEventCount: data.length, persistedEventCount: data.length, offset: 0,
    job: { id: decisionInputs.id + '.123.x', status: 'completed', query: decisionInputs.query,
      timeCreated: now - 60000, timeCompleted: now - 50000 }, ...overrides },
  ...data].map(r => JSON.stringify(r)).join('\n') + '\n';
}

describe('replay and scheduled endpoint', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Date, 'now').mockReturnValue(now);
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('compares the original measurements and never discloses the evidence', () => {
    const report = compareResult(ndjson(), now);
    expect(report).toMatchObject({ state: 'compared', investigationCandidates: 1,
      alerts: { matched: 1 }, correlation: { matched: 1 }, incidents: { matched: 1 } });
    expect(JSON.stringify(report)).not.toContain(service);
    expect(compareResult(ndjson([...rows].reverse()), now)).toEqual(report);
    const altered = rows.map(r => r === fire ? { ...r, signal_type: 'none' } : r);
    expect(compareResult(ndjson(altered), now)).toMatchObject({ alerts: { different: 1 }, differingFields: { signal_type: 1 }, investigationCandidates: 0 });
    expect(compareDecisions([fire, previous, current, { ...attached, incident_id: 'wrong' }], now))
      .toMatchObject({ correlation: { different: 1 }, investigationCandidates: 0 });
    expect(compareDecisions([fire, previous, attached, { ...current, status: 'resolved' }], now))
      .toMatchObject({ incidents: { different: 1 }, investigationCandidates: 0 });
  });

  it('groups two downstream fires into one young incident and withholds incomplete membership', () => {
    const id = 'inc:upstream';
    const prior = { ...previous, svc: 'gateway', incident_id: id, opened_at: t - 200,
      last_fire_at: t - 200, status: 'open' };
    const gateway = { ...prior, ...run(sources.members, 180), severity: 'sev2' };
    const firing = (svc: string) => {
      const alert_id = 'auto:health:' + svc;
      return { ...fire, svc, alert_id, event_id: 'criblapm:alert:' + evaluation + ':' + alert_id };
    };
    const branches = ['inventory', 'orders'].flatMap(svc => [
      { ...edge, parent: prior.svc, child: svc }, firing(svc),
      { ...attached, alert_event_id: firing(svc).event_id, incident_id: id },
      { ...gateway, svc, last_fire_at: t },
    ]);
    const cascade = [prior, gateway, ...branches];
    expect(compareDecisions(cascade, now)).toMatchObject({ state: 'partial', incidents: { unknown: 1 },
      correlation: { matched: 2 }, investigationCandidates: 0 });
    const active = { ...firing(prior.svc), prev_status: 'firing', prev_bad: 2, consecutive_bad: 3,
      event_type: 'evaluated', prev_fire_count: 1 };
    expect(compareDecisions([...cascade, active], now)).toMatchObject({ state: 'compared', alerts: { matched: 3 },
      incidents: { matched: 1 }, correlation: { matched: 2 }, investigationCandidates: 1 });
  });

  it('matches a backend fire when the scheduled alert view starts over a minute later', () => {
    const projected = { ...fire, source_time: t + 71.43, ...run(sources.alerts, 168) };
    const link = { ...attached, ...run(sources.attachments, 210) };
    const fold = { ...current, ...run(sources.members, 260), last_fire_at: projected.source_time };
    const replay = (row: typeof projected) => compareDecisions([previous, edge, row, link, fold], now);
    expect(replay(projected)).toMatchObject({ state: 'compared', correlation: { matched: 1 },
      incidents: { matched: 1 }, investigationCandidates: 1 });
    expect(replay({ ...projected, source_time: t + 211 }))
      .toMatchObject({ correlation: { unknown: 1 }, investigationCandidates: 0 });
  });

  it('does not correlate a firing across evaluation buckets even a second apart', () => {
    const stale = { ...fire, source_time: t - 1 };
    expect(compareDecisions([previous, edge, stale, attached, current], now))
      .toMatchObject({ correlation: { unknown: 1 }, investigationCandidates: 0 });
    const wrongId = 'criblapm-eval:' + (t - 300);
    const replayed = { ...fire, evaluation_id: wrongId, event_id: 'criblapm:alert:' + wrongId + ':' + fire.alert_id };
    expect(compareDecisions([previous, edge, replayed, { ...attached, alert_event_id: replayed.event_id }, current], now))
      .toMatchObject({ correlation: { unknown: 1 }, investigationCandidates: 0 });
  });

  it('checks correlation with one previous snapshot, never counting a carried fold as current', () => {
    const carried = { ...previous, carried: true };
    const fresh = [edge, fire, attached, current];
    expect(compareDecisions(fresh, now)).toMatchObject({ correlation: { unknown: 1 } });
    const report = compareDecisions([carried, ...fresh], now);
    expect(report).toMatchObject({ state: 'compared', correlation: { matched: 1 }, investigationCandidates: 1 });
    expect(compareDecisions([...rows, carried], now)).toEqual(report);
    expect(compareDecisions([carried, ...rows], now)).toEqual(report);
    expect(compareDecisions([...rows, { ...current, carried: true }], now)).toEqual(report);
    expect(compareDecisions([carried, fire, attached, { ...current, carried: true }], now))
      .toMatchObject({ state: 'partial', incidents: { matched: 0 }, investigationCandidates: 0 });
    expect(compareDecisions([{ ...fire, carried: true }], now)).toEqual({ state: 'invalid' });
    expect(compareDecisions([{ ...previous, carried: true, ...run(sources.members, -1900) }, ...fresh], now))
      .toMatchObject({ correlation: { unknown: 1 } });
  });

  it('deduplicates investigation candidates and refuses ambiguous events', () => {
    const id = 'auto:latency:' + service + ':checkout';
    const op = { ...fire, alert_id: id, event_id: 'criblapm:alert:' + evaluation + ':' + id,
      curr_p95_us: 260_000, signal_type: 'latency', prior_ref_n: 0, prior_ref_errors: 0,
      error_ref_n: 0, error_ref_errors: 0 };
    expect(compareDecisions([...rows, op, { ...attached, alert_event_id: op.event_id }], now))
      .toMatchObject({ correlation: { matched: 2 }, investigationCandidates: 1 });
    expect(compareDecisions([...rows, fire], now)).toEqual({ state: 'conflict' });
    expect(compareDecisions([...rows, { ...fire, ...run(sources.alerts, -60) }], now)).toEqual({ state: 'conflict' });
    expect(compareDecisions([previous, edge, fire, attached, { ...current, ...run(sources.members, 45) }], now))
      .toMatchObject({ investigationCandidates: 0 });
    expect(compareDecisions([fire], now)).toMatchObject({ state: 'partial', correlation: { unknown: 1 } });
    expect(compareDecisions([{ ...fire, is_canary: 'true' }], now)).toEqual({ state: 'empty' });
    expect(compareDecisions([{ ...fire, ...run(sources.alerts, -1900) }], now)).toEqual({ state: 'stale' });
  });

  it('rejects incomplete, stale, malformed, foreign and unbounded results', () => {
    const header = JSON.parse(ndjson().split('\n')[0]);
    for (const body of ['<html>', ndjson(rows, { isFinished: false }), ndjson(rows, { offset: 1 }),
      ndjson(rows, { job: { ...header.job, id: 'unrelated' } }),
      ndjson(rows, { job: { ...header.job, query: 'arbitrary' } }),
      ndjson([{ ...fire, curr_errors: 2000 }]), ndjson([{ ...fire, prev_status: 'failed' }]),
      ndjson([{ ...fire, curr_p95_us: null }]), ndjson([{ ...fire, source_run: 'unknown' }])]) {
      expect(compareResult(body, now).state).toBe('invalid');
    }
    expect(compareResult(ndjson(rows, { totalEventCount: 1001 }), now).state).toBe('truncated');
    expect(compareResult(ndjson(Array(maxRows + 1).fill(fire)), now).state).toBe('truncated');
    expect(compareResult(ndjson(), now + 600001).state).toBe('stale');
  });

  const request = () => new Request('https://example.invalid', { method: 'POST',
    body: JSON.stringify({ query: 'unexpected', queryId: 'untrusted', force: true, autoApprove: true }) });
  const inventory = (item: unknown) => Response.json({ items: [item] });
  it('uses only the fixed validated projection and ignores caller-supplied instructions', async () => {
    const http = vi.fn().mockResolvedValueOnce(inventory(decisionInputs)).mockResolvedValueOnce(new Response(ndjson()));
    vi.stubGlobal('fetch', http);
    expect((await onRequest(new Request('https://example.invalid'))).status).toBe(405);
    expect(http).not.toHaveBeenCalled();
    expect(await (await onRequest(request())).json()).toMatchObject({ state: 'compared' });
    expect(http.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
      ['/api/v1/m/default_search/search/saved/criblapm__decision_inputs', 'GET'],
      ['/api/v1/m/default_search/search/query?queryId=criblapm__decision_inputs&force=false&offset=0&limit=1001', 'GET'],
    ]);
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(service);
  });

  it('checks the same fixed projection for an operator replay, including empty JSON pages', async () => {
    const get = vi.fn().mockResolvedValueOnce({ items: [decisionInputs] }).mockResolvedValueOnce(ndjson());
    expect(await compareCached(get)).toEqual(compareResult(ndjson(), now));
    expect(get.mock.calls.map(([path]) => path)).toEqual([
      '/m/default_search/search/saved/criblapm__decision_inputs',
      '/m/default_search/search/query?queryId=criblapm__decision_inputs&force=false&offset=0&limit=1001',
    ]);
    get.mockResolvedValueOnce({ items: [decisionInputs] }).mockResolvedValueOnce(JSON.parse(ndjson([])));
    expect(await compareCached(get)).toEqual({ state: 'empty' });
  });

  it('stops before an unverified query and redacts denials and transport errors', async () => {
    const http = vi.fn();
    vi.stubGlobal('fetch', http);
    for (const patch of [{ id: 'other' }, { schedule: { enabled: false } }, { query: 'edited' }]) {
      http.mockResolvedValueOnce(inventory({ ...decisionInputs, ...patch }));
      expect(await (await onRequest(request())).json()).toEqual({ state: 'unprovisioned' });
    }
    expect(http).toHaveBeenCalledTimes(3);
    for (const status of [403, 500]) {
      http.mockResolvedValueOnce(inventory(decisionInputs)).mockResolvedValueOnce(new Response('private', { status }));
      const response = await onRequest(request());
      expect(response.status).toBe(status === 403 ? 403 : 503);
      expect(await response.text()).not.toContain('private');
    }
  });

  it('keeps the projection read-only and the app grant and packaging guards in sync', () => {
    setCurrentDataset('synthetic');
    const plan = getProvisioningPlan();
    expect(plan.filter(r => r.id === decisionInputs.id)).toEqual([decisionInputs]);
    expect(decisionInputs.query).toContain('dataset="$vt_results"');
    expect(decisionInputs.query).not.toMatch(/\b(export|send|lookup)\b/i);
    expect(decisionInputs.query.match(/dataset="[^"]*"/g)).toEqual(Array(3).fill('dataset="$vt_results"'));
    expect(decisionInputs.query).toContain('source_job == "' + sources.members + '" and isnull(carried)');
    expect(decisionInputs.query).toContain('sort by jobId desc | limit 1 | where previous_rows <= ' + maxRows);
    expect(decisionInputs.query).toMatch(/carried=true\s*\)\s*\| limit 1001$/);
    const grants = parse(readFileSync('config/policies.yml', 'utf8')).policies;
    const expected = Object.entries({
      saved: ['GET', 'POST'], 'saved/*': ['GET'], 'datasets/*': ['GET'], query: ['GET'],
      'srr/exportToSearchEngine': ['GET'], 'srr/exportToLookup': ['GET'], jobs: ['POST'],
    }).map(([path, actions]) => ({ object: '/m/default_search/search/' + path, actions }));
    expect(grants).toEqual(expected);
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
    for (const script of [scripts.deploy, scripts['inspect:pack']]) {
      const grants = expected.map(({ object, actions }) => actions.join('+') + ':' + object);
      expect(script).toContain("--only-grants '" + grants.join(',') + "'");
    }
  });
});
