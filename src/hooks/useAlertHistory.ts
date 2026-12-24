import { useCallback, useEffect, useState } from 'react';
import { relativeTimeMs } from '@criblio/app-utils/time';
import { runStartedMs } from '@criblio/app-utils/vt-results';
import { runQuery } from '../api/cribl';
import { readCachedAlertHistory } from '../api/panelCache';
import { alertHistory, ALERT_HISTORY_ROLLUP_LIMIT } from '../api/queries';
import { mapHistoryRow } from '../utils/alertEpisodes';
import { usePanelRead } from './usePanelRead';
import { useSearchCadence } from './useSearchCadence';

/**
 * History is independent of the live badge and the service's chart range.
 * Only an explicit selection beyond the rollup window needs a live scan.
 * Keep its signal separate from the active-alert poll's query generation.
 */
export function useAlertHistory(range: string, limit = ALERT_HISTORY_ROLLUP_LIMIT, service?: string, revision = 0, enabled = true) {
  const cadence = useSearchCadence();
  const live = range === '-30d';
  const interval = live ? 0 : relativeTimeMs('-' + cadence)!;
  const [epoch, setEpoch] = useState(0);
  const load = useCallback(async (signal: AbortSignal) => {
    const cap = live ? 500 : ALERT_HISTORY_ROLLUP_LIMIT;
    const rows = live
      ? await runQuery(alertHistory(cap, service), range, 'now', cap, signal)
      : await readCachedAlertHistory(signal);
    if (!rows) return {
      events: undefined,
      notice: 'No saved alert history is available. The rollup may still be running or have no transitions.',
    };
    const now = Date.now();
    const start = now - (relativeTimeMs(range) ?? 0);
    const asOf = live ? null : runStartedMs(rows[0]?.jobId);
    const notices: string[] = [];
    if (!live && (!asOf || now - asOf > 2 * interval)) {
      notices.push(asOf ? 'History may be stale. Last rollup started ' + new Date(asOf).toLocaleString() + '.'
        : 'History freshness is unknown.');
    }
    if (rows.length >= cap) notices.push('The result limit was reached. History may be incomplete.');
    const events = rows
      .filter(row => (!service || row.svc === service) && Number(row._time) * 1000 >= start && Number(row._time) * 1000 <= now)
      .sort((a, b) => Number(b._time) - Number(a._time))
      .slice(0, limit)
      .map(row => ({ ...mapHistoryRow(row), hasRate: row.curr_error_rate != null }));
    return { events, notice: notices.join(' ') };
  }, [interval, limit, live, range, service]);
  const result = usePanelRead(enabled ? load : null, epoch + revision);
  const refresh = useCallback(() => {
    if (!result.loading) setEpoch(n => n + 1);
  }, [result.loading]);

  // Schedule from completion. A slow request must never overlap the next
  // automatic refresh, and explicit wide searches must never repeat.
  useEffect(() => {
    if (!enabled || live || result.loading) return;
    const poll = window.setInterval(() => {
      if (!document.hidden) refresh();
    }, interval);
    return () => window.clearInterval(poll);
  }, [enabled, interval, live, refresh, result.loading]);

  return {
    events: result.data?.events,
    notice: result.data?.notice,
    loading: result.loading,
    error: result.error && (result.error + (result.data?.events ? ' Showing previous results.' : '')),
    refresh,
  };
}
