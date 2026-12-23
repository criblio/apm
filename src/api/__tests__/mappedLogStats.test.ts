import { expect, it } from 'vitest';
import { TIME_RANGES, binSecondsFor } from '@criblio/app-utils/time';
import { bucketLimit, logBuckets, logGroups, logStatsQuery, serviceLimit } from '../mappedLogStats';
import { logServices, searchLogs } from '../queries';

it('scopes each mapped log read to an explicit validated view', () => {
  for (const build of [logStatsQuery, (id: string) => logStatsQuery(id, 60), logServices,
    (id: string) => searchLogs({ service: 'checkout', minSeverity: 17, limit: 50 }, id)]) {
    expect(build('mapped_logs')).toMatch(/^dataset="mapped_logs"\s*\|/);
    for (const id of ['', 'wrong" | limit 1', '*']) expect(() => build(id)).toThrow();
  }
  expect(logStatsQuery('logs')).toContain('limit ' + (serviceLimit + 1));
  expect(logStatsQuery('logs')).toContain('errors=countif(severity_number>=17)');
  expect(logStatsQuery('logs')).toContain('warnings=countif(severity_number>=13 and severity_number<17)');
  for (const {value} of TIME_RANGES) {
    const step = binSecondsFor(value);
    expect(logStatsQuery('logs', step)).toContain('bin(_time, ' + step + 's)');
  }
  for (const step of [0, -1, 901, NaN]) expect(() => logStatsQuery('logs', step)).toThrow();
});

const counts = { events: 230, warnings: 3, errors: 1 };
const row = { ...counts, svc: 'orders', last_seen: '1798043700.125' };

it('uses full counts and epoch seconds and distinguishes partial service lists from incomplete timelines', () => {
  expect(logBuckets([{...counts, bucket: 1798043700, events: '230'}])).toEqual([{ ...counts, t: 1798043700000 }]);
  expect(logGroups([row])).toEqual({ services: [{ ...counts, service: 'orders', last: 1798043700125 }], truncated: false });
  const many = logGroups(Array.from({length: serviceLimit + 1}, (_,i) => ({...row,svc: 's' + i})));
  expect(many.services).toHaveLength(serviceLimit);
  expect(many.truncated).toBe(true);
  expect(() => logBuckets(Array(bucketLimit).fill({ ...counts, bucket: 1798043700 }))).toThrow(/incomplete/);
  expect(logBuckets([])).toEqual([]);
  expect(logGroups([])).toEqual({services: [], truncated: false});
});

it('does not convert missing or inconsistent Search results to healthy counts', () => {
  for (const patch of [{events: null}, {errors: ''}, {errors: 229}, {warnings: -1}, {last_seen: true},
    {svc: ' '}, {events: 1.5}, {warnings: undefined}, {last_seen: 'bad'}]) {
    expect(() => logGroups([{...row, ...patch}])).toThrow(/incomplete/);
  }
});
