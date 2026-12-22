import { expect, it, vi } from 'vitest';
import { monitorQuery, replayMonitors, scoreMonitor } from '../../../eval/monitorReplay';
import { resources } from '../applicationScope';
import { INCIDENT_GROUPER_PRODUCER } from '../generatedEventContract';

const start = 1_750_000_200;
const window = { start, end: start + 7 * 300 };
const control = 'app-' + '7'.repeat(32);
const source = resources(control).events!;
const alert_id = 'auto:health:shop';
const episode = ['ok', 'pending', 'firing', 'resolving', 'resolving', 'ok', 'ok'];

function events(affected: boolean) {
  const producer = resources(affected ? undefined : control).searchPrefix + 'home_alerts';
  const states = episode.map(status => affected ? status : 'ok');
  const good = affected ? [0, 1, 0, 0, 1, 2, 3, 4] : [0, 1, 2, 3, 4, 5, 6, 7];
  const bad = affected ? [0, 0, 1, 2, 0, 0, 0, 0] : good.map(() => 0);
  return states.map((alert_status, i) => {
    const bucket = start + i * 300;
    const evaluation_id = 'criblapm-eval:' + bucket;
    const is_bad = bad[i + 1] > 0;
    return {
      record_kind: 'evaluation', producer, alert_id, svc: 'shop', evaluation_id, _time: bucket + 60,
      event_id: 'criblapm:alert:' + evaluation_id + ':' + alert_id, is_bad, alert_status,
      event_type: affected && i === 2 ? 'firing' : affected && i === 5 ? 'resolved' : 'evaluated',
      signal_type: is_bad ? 'error_rate' : 'none', curr_errors: is_bad ? 150 : 0, prev_errors: 0,
      curr_requests: 1000, prev_requests: 1000, curr_p95_us: 1000, prev_p95_us: 1000, low_volume: 'false',
      consecutive_bad: bad[i + 1], consecutive_good: good[i + 1], fire_count: Number(affected && i >= 2),
      prev_status: states[i - 1] ?? 'ok', prev_bad: bad[i], prev_good: good[i], prev_fire_count: Number(affected && i > 2),
      prior_ref_n: affected && i >= 2 && i <= 6 ? 1000 : 0, prior_ref_errors: 0,
      error_ref_n: affected && i >= 1 && i <= 5 ? 1000 : 0, error_ref_errors: 0,
    };
  });
}

const primary = events(true);
const healthy = events(false);
const fire = primary[2];
const link = {
  record_kind: 'incident', event_type: 'attached', author: 'system', producer: INCIDENT_GROUPER_PRODUCER,
  _time: fire._time, incident_id: 'inc:123', event_id: 'inc:123:attach:' + fire.event_id,
  services: 'shop', alert_event_id: fire.event_id,
};

it('scores the same service and identical logical event IDs in two independent stores', async () => {
  expect(healthy[2].event_id).toBe(fire.event_id);
  const read = vi.fn(async (query: string) => query.startsWith('dataset="' + source + '"')
    ? healthy : [link, ...primary].reverse());
  const report = await replayMonitors(read, 'apm_events_r123456789abcdef0', 'shop', window, control);
  expect(read.mock.calls[0][0]).toContain('dataset="apm_events_r123456789abcdef0"');
  expect(read.mock.calls[1][0]).toContain('dataset="' + source + '"');
  expect(report).toMatchObject({ isolation: 'passed',
    affected: { focused: 7, fires: 1, attachments: 1, resolutions: 1, failures: [] },
    control: { focused: 7, fires: 0, attachments: 0, resolutions: 0, failures: [] } });
  expect((await replayMonitors(read, 'apm_events', 'shop', window)).isolation).toBe('untested');
  const moved = async (q: string) => q.includes(source) ? [...healthy, link] : primary;
  const failure = await replayMonitors(moved, 'apm_events', 'shop', window, control);
  expect(failure.affected.failures).toContain('unverified attachment');
  expect(failure.control?.failures).toContain('control changed');
  expect(failure.isolation).toBe('failed');
});

it('requires exactly one matching system attachment, a baseline and a settled recovery', () => {
  const score = (rows: Record<string, unknown>[]) => scoreMonitor(rows, 'shop', window, 'affected').failures;
  for (const patch of [{ services: 'other' }, { producer: 'other' }, { _time: start }, { author: 'other' },
    { incident_id: 'inc:wrong' }, { alert_event_id: primary[1].event_id }, { event_id: 'other' }]) {
    expect(score([...primary, { ...link, ...patch }])).toContain('unverified attachment');
  }
  expect(score([...primary, link, link])).toContain('unverified attachment');
  expect(score([...primary, link, ...Array(1000).fill({})])).toContain('truncated results');
  for (const shortened of [primary.slice(1), primary.slice(0, -1)]) {
    expect(score([...shortened, link])).toContain('missing baseline or stable recovery');
  }
});

it('never counts silence, a wrong writer, duplicate buckets, unverified inputs or a noisy control as healthy', () => {
  const extraFire = { ...fire, producer: healthy[0].producer, alert_id: 'auto:latency:shop:buy' };
  for (const rows of [[], healthy.slice(1), [...healthy, healthy[2]], [...healthy, extraFire],
    primary.map(r => ({ ...r, producer: healthy[0].producer })),
    ...[{ producer: primary[0].producer }, { svc: 'other' }, { low_volume: null }, { curr_requests: 0 },
      { prev_good: 90 }, { event_type: 'resolved' }, { _time: start - 1 }]
      .map(patch => [{ ...healthy[0], ...patch }, ...healthy.slice(1)])]) {
    expect(scoreMonitor(rows, 'shop', window, 'control', control).failures.length).toBeGreaterThan(0);
  }
});

it('rejects shared stores, unsafe identifiers and partial or unbounded windows before any job', async () => {
  const read = vi.fn(async () => []);
  for (const id of [control, '', '../app']) {
    await expect(replayMonitors(read, source, 'shop', window, id)).rejects.toThrow();
  }
  expect(read).not.toHaveBeenCalled();
  expect(() => monitorQuery('foo" | limit 1', 'shop', window)).toThrow();
  for (const end of [start, start + 1, start + 7 * 3600]) {
    expect(() => monitorQuery('apm_events', 'shop', { start, end })).toThrow();
  }
  const query = monitorQuery('apm_events', 'shop', window);
  expect(query).toContain('is_canary');
  expect(query).toContain('auto:health:shop');
  expect(query).toContain('| limit 1001');
  expect(query).not.toMatch(/\|\s*(export|send)\b/);
});
