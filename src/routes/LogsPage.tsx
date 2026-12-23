import { useQueryParam, useRangeParam } from '@criblio/app-utils/url-state';
/**
 * Log Explorer tab — standalone log search not tied to a trace ID.
 *
 * Users land here when they want to browse logs by service / severity /
 * text search across the whole dataset, not just "what logs ran inside
 * this trace." This is the primary surface for diagnosing failure
 * scenarios that manifest in logs rather than traces (Kafka consumer
 * lag, k8s probe failures, OOM restarts, GC pauses).
 *
 * Filters:
 *  - service (dropdown, from listLogServices())
 *  - severity (multi-button: all / error+ / warn+ / info+ / debug)
 *  - body contains (free-text)
 *  - lookback (shared TimeRangePicker)
 *  - limit (1..1000)
 *
 * Results render through the shared TraceLogsView with the absolute-
 * timestamp mode so each row shows local wall-clock instead of offset.
 */
import { useCallback, useMemo, useState } from 'react';
import TraceLogsView from '../components/TraceLogsView';
import TimeRangePicker from '../components/TimeRangePicker';
import StatusBanner from '../components/StatusBanner';
import { PartialFailureBanner } from '@criblio/app-utils/partial-failure-banner';
import { listLogServices, searchLogs } from '../api/search';
import { useDataset } from '@criblio/app-utils/dataset';
import { TIME_RANGES } from '@criblio/app-utils/time';
import { verifyLink, type SignalLink } from '../api/mappedSignals';
import { usePanelRead } from '../hooks/usePanelRead';
import s from './LogsPage.module.css';

const DEFAULT_RANGE = '-1h';
const DEFAULT_LIMIT = 200;

/** Severity filter presets. The UI collapses OTel's 1–24 number scale
 * into friendly named tiers that match what you see elsewhere in the
 * app. "Error+" means "error or fatal"; "warn+" means "warn or worse". */
type SeverityTier = 'any' | 'debug' | 'info' | 'warn' | 'error';

const TIER_MIN_SEVERITY: Record<SeverityTier, number | undefined> = {
  any: undefined,
  debug: 5,
  info: 9,
  warn: 13,
  error: 17,
};

export default function LogsPage({ mapped, errorsOnly = false }: { mapped?: SignalLink; errorsOnly?: boolean }) {
  const dataset = useDataset();
  const [requested, setRange] = useRangeParam(DEFAULT_RANGE, { legacy: ['lookback'] });
  const range = mapped && !TIME_RANGES.some(item => item.value === requested) ? DEFAULT_RANGE : requested;
  const [service, setService] = useQueryParam('service', '');
  const [severity, setSeverity] = useState<SeverityTier>('any');
  const [bodyQuery, setBodyQuery] = useState('');
  const [limit, setLimit] = useState(DEFAULT_LIMIT);
  const [refresh, setRefresh] = useState(0);
  const [catalogRetry, setCatalogRetry] = useState(0);
  const [catalogRange, setCatalogRange] = useState<string>();
  const [committedBody, setCommittedBody] = useState('');

  const readLogs = useCallback(async (signal: AbortSignal) => {
    if (mapped) await verifyLink(mapped, signal);
    const rows = await searchLogs({
      service: service || undefined,
      minSeverity: errorsOnly ? 17 : TIER_MIN_SEVERITY[severity],
      bodyContains: committedBody || undefined, limit,
    }, range, 'now', signal, mapped?.view);
    if (!signal.aborted) setCatalogRange(range);
    return rows;
  }, [mapped, service, errorsOnly, severity, committedBody, limit, range]);
  const results = usePanelRead(readLogs, refresh);
  const logs = results.data ?? [];
  const readServices = useCallback(async (signal: AbortSignal) => {
    if (mapped) await verifyLink(mapped, signal);
    return listLogServices(range, signal, mapped?.view);
  }, [mapped, range]);
  // Keep service discovery off the initial results path. On denied reads
  // never start another Search job or substitute the installed source.
  const catalog = usePanelRead(catalogRange === range ? readServices : null, catalogRetry);
  const services = catalog.data ?? [];
  function apply() {
    const text = bodyQuery.trim();
    if (text === committedBody) setRefresh(n => n + 1);
    else setCommittedBody(text);
  }

  const severityButtons: Array<{ id: SeverityTier; label: string }> = useMemo(
    () => [
      { id: 'any', label: 'Any' },
      { id: 'error', label: 'Error+' },
      { id: 'warn', label: 'Warn+' },
      { id: 'info', label: 'Info+' },
      { id: 'debug', label: 'Debug+' },
    ],
    [],
  );

  return (
    <div className={mapped ? s.mapped : s.layout}>
      <aside className={s.sidebar}>
        <div className={s.panel}>
          <div className={s.panelHeader}>
            <span className={s.panelTitle}>Filters</span>
            <span className={s.panelHint}>{services.length} services</span>
          </div>

          <label className={s.field}>
            <span className={s.fieldLabel}>Service</span>
            <select
              className={s.select}
              value={service}
              onChange={(e) => setService(e.target.value)}
            >
              <option value="">All services</option>
              {service && !services.includes(service) && <option value={service}>{service}</option>}
              {services.map((svc) => (
                <option key={svc} value={svc}>
                  {svc}
                </option>
              ))}
            </select>
          </label>

          {!errorsOnly && <div className={s.field}>
            <span className={s.fieldLabel}>Severity</span>
            <div className={s.sevGroup}>
              {severityButtons.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className={`${s.sevBtn} ${severity === b.id ? s.sevBtnActive : ''}`}
                  onClick={() => setSeverity(b.id)}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>}

          <label className={s.field}>
            <span className={s.fieldLabel}>Body contains</span>
            <input
              type="text"
              className={s.input}
              placeholder="free-text substring"
              value={bodyQuery}
              onChange={(e) => setBodyQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') apply();
              }}
            />
          </label>

          <label className={s.field}>
            <span className={s.fieldLabel}>Lookback</span>
            <TimeRangePicker value={range} onChange={setRange} />
          </label>

          <label className={`${s.field} ${s.numericField}`}>
            <span className={s.fieldLabel}>Limit</span>
            <input
              type="number"
              min={1}
              max={1000}
              step={50}
              className={`${s.input} ${s.numericInput}`}
              value={limit}
              onChange={(e) =>
                setLimit(
                  Math.max(
                    1,
                    Math.min(1000, Math.floor(Number(e.target.value)) || DEFAULT_LIMIT),
                  ),
                )
              }
            />
          </label>

          <button
            type="button"
            className={s.applyBtn}
            onClick={apply}
          >
            Apply
          </button>
        </div>
      </aside>

      <section className={s.results}>
        <div className={s.hero}>
          <div>
            <h1 className={s.heroTitle}>{errorsOnly ? 'Error logs' : 'Logs'}</h1>
            <div className={s.heroSubtitle}>
              {errorsOnly ? 'Error and fatal events' : 'Log events'} from <code>{mapped?.view ?? dataset}</code> · newest first
            </div>
          </div>
        </div>

        {results.error && <StatusBanner kind="error">{results.error} {results.data && 'Previous results may be stale.'}</StatusBanner>}
        <PartialFailureBanner
          failures={catalog.error ? { 'Log service catalog': catalog.error } : {}}
          onRetry={() => setCatalogRetry((value) => value + 1)}
        />

        {(!results.error || results.data) && <TraceLogsView
          logs={logs}
          loading={results.loading && !results.data}
          title="Results"
          subtitle={
            results.loading
              ? 'Searching…'
              : `${logs.length.toLocaleString()} entr${logs.length === 1 ? 'y' : 'ies'} — newest first`
          }
          absoluteTimestamps
          fillHeight={!mapped}
          compact={!!mapped}
          allowTraceLinks={!mapped}
          emptyMessage="No logs match these filters."
        />}
      </section>
    </div>
  );
}
