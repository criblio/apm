import { useEffect, useState } from 'react';
import { Button, IconButton, Tag, TextField } from '@capra/core';
import { ChevronLeft, ChevronRight, Plus } from '@capra/icons';
import { listSessions } from '../api/serverInvestigator';
import { usePanelRead } from '../hooks/usePanelRead';
import StatusBanner from './StatusBanner';
import s from './ServerInvestigator.module.css';

const pageSize = 20;

function age(timestamp: number) {
  const minutes = Math.floor((Date.now() - timestamp) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + 'm ago';
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h ago';
  return Math.floor(minutes / 1440) + 'd ago';
}

export interface SessionPreview {
  title: string;
  status?: 'Running' | 'Review' | 'Partial' | 'Stopped' | 'Done';
}

interface Props {
  activeId?: string;
  previews: Map<string, SessionPreview>;
  disabled: boolean;
  revision: number;
  refresh: () => void;
  select: (id?: string) => void;
}

// ARE lists state and time, without titles. Use the questions the member
// has opened here, without fetching every transcript or copying prompts to KV.
export default function InvestigationsSidebar({ activeId, previews, disabled, revision, refresh, select }: Props) {
  const [collapsed, setCollapsed] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const history = usePanelRead(listSessions, revision);
  // A member may leave a running session to look at a different one.
  // Refresh only while the list can change, without reading transcripts.
  const backgroundRun = history.data?.some(run => run.state === 'working' && run.sessionId !== activeId);
  useEffect(() => {
    if (!backgroundRun || collapsed || history.loading || history.error) return;
    const tick = setTimeout(refresh, 15_000);
    return () => clearTimeout(tick);
  }, [backgroundRun, collapsed, history.loading, history.error, refresh]);
  const rows = history.data?.map(run => {
    const preview = previews.get(run.sessionId);
    const time = new Date(run.createdAt);
    const stamp = time.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
    const savedStatus = preview?.status === 'Running' && activeId !== run.sessionId ? undefined : preview?.status;
    const label = run.state === 'idle' ? 'Idle' : run.state === 'inactive' ? 'Inactive' : run.state;
    const status = run.state === 'working' ? 'Running' : savedStatus ?? label;
    return { ...run, status, stamp, title: preview?.title, ago: age(time.getTime()) };
  }).filter(row => [row.title, row.status, row.stamp, row.ago].join(' ').toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <aside aria-label="Recent sessions" className={s.history} data-collapsed={collapsed}>
      <div className={s.row}>
        <h3>Recent sessions</h3>
        <IconButton size="sm" icon={collapsed ? ChevronRight : ChevronLeft}
          aria-label={collapsed ? 'Show investigations' : 'Collapse panel'}
          aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)} />
      </div>
      {!collapsed && <>
        <Button leadingIcon={Plus} size="sm" block disabled={disabled} onClick={() => select()}>New investigation</Button>
        <TextField aria-label="Search sessions" placeholder="Search sessions" value={query}
          onChange={value => { setQuery(value); setLimit(pageSize); }} />
        {history.error && <StatusBanner kind="error">{history.error}{rows && ' Showing the last successful list.'}</StatusBanner>}
        <div className={s.list}>
          {history.loading && !rows && <p role="status">Loading sessions…</p>}
          {!history.error && !rows?.length && !history.loading && <p>
            {query.trim() ? 'No matching sessions.' : 'No server investigations yet.'}
          </p>}
          {rows?.slice(0, limit).map(row => (
            <button key={row.sessionId} type="button" className={s.session} disabled={disabled}
              aria-pressed={activeId === row.sessionId} onClick={() => {
                if (window.matchMedia('(max-width: 760px)').matches) setCollapsed(true);
                select(row.sessionId);
              }}>
              <strong>{row.title || row.stamp}</strong>
              <span className={s.row}>
                <time dateTime={row.createdAt} title={row.stamp}>{row.ago}</time>
                <Tag color={row.status === 'Review' || row.status === 'Partial' ? 'warning' : row.status === 'Running' ? 'info' :
                  row.status === 'Done' ? 'success' : 'default'}>{row.status}</Tag>
              </span>
            </button>
          ))}
          {rows && rows.length > limit && <Button variant="tertiary" size="sm" onClick={() => setLimit(limit + pageSize)}>Load older</Button>}
        </div>
        <div className={s.row}>
          <span className={s.muted}>{rows && rows.length + (rows.length === 1 ? ' session' : ' sessions')}</span>
          <Button variant="tertiary" size="sm" onClick={refresh} disabled={history.loading}>Refresh</Button>
        </div>
      </>}
    </aside>
  );
}
