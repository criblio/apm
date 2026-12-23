import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, TextField } from '@capra/core';
import { useQueryParam, useRangeParam } from '@criblio/app-utils/url-state';
import { TIME_RANGES, durationMs } from '@criblio/app-utils/time';
import type { SignalLink } from '../api/mappedSignals';
import { readDirectory, readService, viewLimit } from '../api/mappedServiceReads';
import { directory, type Observation, type Evidence, type Reading } from '../api/mappedServices';
import { hostQuery, utilization, type Placement } from '../api/mappedHosts';
import { queryRange, stepForRange } from '../api/metrics';
import { usePanelRead } from '../hooks/usePanelRead';
import TimeRangePicker from '../components/TimeRangePicker';
import StatusBanner from '../components/StatusBanner';
import { labels } from './useMappingTask';
import { mappedPath } from './paths';
import s from './MappedLogs.module.css';

type Props = { id: string; active: SignalLink; links: SignalLink[]; add: (service?: string) => void };
type Route = (link: SignalLink, page: Parameters<typeof mappedPath>[2], service?: string) => string;
const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 3 });

function Host({ host, range }: { host: Placement; range: string }) {
  const [show, setShow] = useState(false);
  const cpu = hostQuery(host.id, true),
    memory = hostQuery(host.id, false);
  const check = useCallback(
    async (signal: AbortSignal) => {
      if (!cpu || !memory) return;
      const opts = { earliest: range, latest: 'now', step: stepForRange(range), signal };
      const results = await Promise.allSettled([queryRange(cpu, opts), queryRange(memory, opts)]);
      return results.map((r, i) => {
        if (r.status === 'rejected') return 'read failed';
        const n = utilization(host, r.value, i === 0);
        return n === undefined ? 'no unique match' : n + '%';
      });
    },
    [cpu, memory, host, range],
  );
  const result = usePanelRead(show ? check : null, 0);
  return (
    <div className={s.controls}>
      <strong>{host.name || host.id}</strong>
      <span>
        {new Date(host.first * 1000).toLocaleTimeString()} – {new Date(host.last * 1000).toLocaleTimeString()}
      </span>
      {!cpu ? (
        <span>Stable host ID required for utilization</span>
      ) : !show ? (
        <Button size="sm" variant="secondary" onClick={() => setShow(true)}>
          Check host metrics
        </Button>
      ) : result.loading ? (
        <span role="status">Checking utilization…</span>
      ) : (
        result.data && (
          <span>
            CPU busy {result.data[0]} · Memory used {result.data[1]}
          </span>
        )
      )}
    </div>
  );
}

function Comparison({ current, previous, seconds }: { current: Evidence; previous?: Evidence; seconds: number }) {
  if (current.type === 'metrics')
    return (
      <div className={s.metric}>
        <strong>
          {current.metric} · {current.kind} · {fmt(current.low)} – {fmt(current.high)} {current.unit}
        </strong>
        <span>{fmt(current.samples)} samples</span>
        <span>
          {previous?.type === 'metrics'
            ? 'Previous range ' + fmt(previous.low) + ' – ' + fmt(previous.high) + ' ' + previous.unit
            : 'Previous range unavailable'}
        </span>
      </div>
    );
  const inbound = current.type === 'spans' && current.inbound;
  const logs = current.type === 'logs';
  const unit = logs ? 'Log events' : inbound ? 'Server spans' : 'Other spans';
  const prior = previous && previous.type !== 'metrics' ? previous : undefined;
  const share = (n: number, total: number) => fmt((100 * n) / total) + '%';
  return (
    <div className={s.reading}>
      <div>
        {unit}
        <strong>{fmt(current.samples)}</strong>
        {fmt(current.samples / seconds)} per second
      </div>
      <div>
        Errors{' '}
        <strong className={current.errors ? s.errors : undefined}>{share(current.errors, current.samples)}</strong>
        {fmt(current.errors)} of {fmt(current.samples)}
        {logs && <> · {fmt(current.warnings)} warnings</>}
      </div>
      {current.p95 !== undefined && (
        <div>
          {logs ? 'Recorded duration' : 'Span duration'} p95 <strong>{fmt(current.p95)} ms</strong>
          {logs && <>{fmt(current.durations)} readings</>}
        </div>
      )}
      {logs && current.reported !== undefined && (
        <div>
          Reported rate <strong>{fmt(current.reported)}/s</strong>Mean of {fmt(current.rates)} readings
        </div>
      )}
      {prior ? (
        <div>
          Previous interval · {fmt(prior.samples)} {unit.toLowerCase()} · {fmt(prior.errors)}{' '}
          {prior.errors === 1 ? 'error' : 'errors'} ({share(prior.errors, prior.samples)})
          {prior.p95 !== undefined && <> · p95 {fmt(prior.p95)} ms</>}
          {prior.type === 'logs' && prior.reported !== undefined && <> · reported {fmt(prior.reported)}/s</>}
        </div>
      ) : (
        <span>Previous interval unavailable</span>
      )}
    </div>
  );
}

function Detail({
  readings,
  service,
  seconds,
  range,
  route,
}: {
  readings: Reading<Evidence>[];
  service: string;
  seconds: number;
  range: string;
  route: Route;
}) {
  const current = readings.flatMap((r) => r.rows.filter((row) => row.current));
  const request = current.filter((r) => r.type === 'spans' && r.inbound);
  const errors = current.some((row) => row.type !== 'metrics' && row.errors > 0);
  return (
    <>
      <div className={s.health} data-errors={errors}>
        <div className={s.controls}>
          {(['logs', 'metrics', 'spans'] as const).map((type) => (
            <span key={type} className={s.signal} data-active={current.some((r) => r.type === type)}>
              {labels[type]} ·{' '}
              {current.some((r) => r.type === type)
                ? 'observed'
                : readings.some((r) => r.link.type === type)
                  ? 'no evidence'
                  : 'unlinked'}
            </span>
          ))}
        </div>
        <strong>
          {request.length
            ? request.some((r) => r.type === 'spans' && r.errors)
              ? 'Errors on server spans'
              : 'No errors on observed server spans'
            : errors
              ? 'Errors observed · request impact unknown'
              : 'Request health unknown'}
        </strong>
        <p>
          Compare each source with the previous interval. Log error percentages describe log records. Server spans
          measure incoming requests.
        </p>
      </div>
      {readings.map(({ link, rows, unavailable, hosts, hostError, moreHosts, truncated }) => {
        const observations = rows.filter((row) => row.current);
        if (unavailable) return null;
        return (
          <section className={s.panel} key={link.view}>
            <div className={s.top}>
              <h2>
                {labels[link.type]} · {link.view}
              </h2>
              <div className={s.controls}>
                {link.type === 'logs' ? (
                  <>
                    <Link to={route(link, 'logs', service)}>Browse logs</Link>
                    <Link to={route(link, 'errors', service)}>View errors</Link>
                  </>
                ) : link.type === 'metrics' ? (
                  <Link to={route(link, 'metrics', service)}>Chart metrics</Link>
                ) : (
                  <Link to={route(link, 'traces', service)}>Inspect trace</Link>
                )}
              </div>
            </div>
            {truncated && <p>Partial results. Showing up to 40 groups across both intervals.</p>}
            {!observations.length && <p>No observations for this service in the selected interval.</p>}
            {observations.map((row, i) => (
              <Comparison
                key={i}
                current={row}
                seconds={seconds}
                previous={rows.find(
                  (old) =>
                    !old.current &&
                    old.type === row.type &&
                    (row.type === 'logs' ||
                      (old.type === 'spans' && row.type === 'spans' && old.inbound === row.inbound) ||
                      (row.type === 'metrics' &&
                        old.type === 'metrics' &&
                        old.metric === row.metric &&
                        old.kind === row.kind &&
                        old.unit === row.unit)),
                )}
              />
            ))}
            {hostError && <p role="alert">Host placement unavailable for this view.</p>}
            {!!hosts?.length && (
              <>
                <h3>Host context</h3>
                <p>Mean native utilization during observed placement. Each reading describes the whole machine.</p>
                {moreHosts && <p>Showing the 20 most recent placements.</p>}
                {hosts.map((host) => (
                  <Host key={JSON.stringify(host)} host={host} range={range} />
                ))}
              </>
            )}
          </section>
        );
      })}
      {!readings.some((r) => r.hosts?.length) && (
        <p>No host confirmed. Include a stable host ID in a mapping to check CPU and memory.</p>
      )}
    </>
  );
}

function Directory({
  readings,
  route,
  active,
}: {
  readings: Reading<Observation>[];
  route: Route;
  active: SignalLink;
}) {
  const [filter, setFilter] = useState('');
  const services = directory(readings).filter((r) =>
    r.service.toLowerCase().includes(filter.toLowerCase().trim()),
  );
  const logOnly = readings.every((r) => r.link.type === 'logs');
  return (
    <>
      <div className={s.top}>
        <TextField label="Filter services" value={filter} onChange={setFilter} />
        <span>Choose a service to compare available signals. A dash means no observation.</span>
      </div>
      {services.length ? (
        <div className={s.table}>
          <table aria-label={logOnly ? 'Log events by service' : 'Mapped services'}>
            <thead>
              <tr>
                <th>Service</th>
                <th>Logs</th>
                <th>Log errors</th>
                {!logOnly && (
                  <>
                    <th>Metric samples</th>
                    <th>Spans</th>
                    <th>Span errors</th>
                  </>
                )}
                <th>Last seen</th>
              </tr>
            </thead>
            <tbody>
              {services.map(({ service, sources }) => {
                const cell = (type: SignalLink['type'], error = false) => {
                  const matches = sources.filter((r) => r.link.type === type);
                  if (!matches.length) return '—';
                  if (matches.length > 1) return matches.length + ' views';
                  const row = matches[0];
                  if (error && type === 'logs' && row.errors)
                    return (
                      <Link
                        className={s.errors}
                        aria-label={'Open error logs for ' + service}
                        to={route(row.link, 'errors', service)}
                      >
                        {fmt(row.errors)}
                      </Link>
                    );
                  return fmt(error ? row.errors! : row.samples);
                };
                const last = new Date(Math.max(...sources.map((r) => r.last)));
                return (
                  <tr key={service}>
                    <td>
                      <Link to={route(active, 'services', service)}>{service}</Link>
                    </td>
                    <td>{cell('logs')}</td>
                    <td>{cell('logs', true)}</td>
                    {!logOnly && (
                      <>
                        <td>{cell('metrics')}</td>
                        <td>{cell('spans')}</td>
                        <td>{cell('spans', true)}</td>
                      </>
                    )}
                    <td>
                      <time title={last.toLocaleString()}>{last.toLocaleTimeString()}</time>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p>{filter ? 'No service matches this filter.' : 'No services returned in this interval.'}</p>
      )}
    </>
  );
}

export default function MappedServices({ id, active, links, add }: Props) {
  const [requested, setRange] = useRangeParam('-1h');
  const [service] = useQueryParam('service', '');
  const [refresh, setRefresh] = useState(0);
  const range = TIME_RANGES.some((r) => r.value === requested) ? requested : '-1h';
  const seconds = durationMs(range, 3600000) / 1000;
  const ordered = useMemo(() => [active, ...links.filter((l) => l !== active)], [active, links]);
  const list = useCallback((signal: AbortSignal) => readDirectory(ordered, range, signal), [ordered, range]);
  const one = useCallback(
    (signal: AbortSignal) => readService(ordered, service, seconds, signal),
    [ordered, service, seconds],
  );
  const index = usePanelRead(!service ? list : null, refresh);
  const detail = usePanelRead(service ? one : null, refresh);
  const result = service ? detail : index;
  const route: Route = (link, page, name) =>
    mappedPath(id, link.view, page) + '?' + new URLSearchParams(name ? { range, service: name } : { range });
  return (
    <div className={s.dashboard}>
      <div className={s.top}>
        <div>
          {service && <Link to={route(active, 'services')}>All services</Link>}
          <h1>{service || 'Services'}</h1>
        </div>
        <div className={s.controls}>
          <TimeRangePicker value={range} onChange={setRange} />
          <Button size="sm" variant="secondary" onClick={() => add(service || undefined)}>
            Add telemetry
          </Button>
          <Button size="sm" variant="secondary" disabled={result.loading} onClick={() => setRefresh((n) => n + 1)}>
            Refresh
          </Button>
        </div>
      </div>
      {result.loading && <p role="status">Checking linked views…</p>}
      {result.error && (
        <StatusBanner kind="error">
          {result.error} {result.data && 'Previous results may be stale.'}
        </StatusBanner>
      )}
      {links.length > viewLimit && (
        <p>Showing the selected view and {viewLimit - 1} others. Select another view to include it.</p>
      )}
      {result.data?.map((r) =>
        r.unavailable ? (
          <StatusBanner key={r.link.view} kind="error">
            {r.link.view} unavailable. Check Search access and the view definition.
          </StatusBanner>
        ) : r.truncated && !service ? (
          <p key={r.link.view}>{r.link.view} returned over 500 services. Narrow the range.</p>
        ) : null,
      )}
      {service
        ? detail.data && <Detail readings={detail.data} {...{ service, seconds, range, route }} />
        : index.data && <Directory readings={index.data} {...{ route, active }} />}
    </div>
  );
}
