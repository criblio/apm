import { Button, Table } from '@capra/core';
import { DEFAULT_MAX_ROWS, formatCell, inferColumns } from '@criblio/app-utils/investigator';
import { useState } from 'react';
import type { RunSearchUi } from '../api/agentTools';
import { formatDurationUs } from '../utils/spans';
import s from './SearchEvidenceCard.module.css';

const labels = new Map(Object.entries({
  _time: 'Time (local)', service_name: 'Service', svc: 'Service', name: 'Operation', operation: 'Operation',
  duration_ms: 'Duration', p95_ms: 'p95', status_code: 'Span status', trace_id: 'Trace ID',
  span_id: 'Span ID', parent_span_id: 'Parent span ID',
}));
const order = Array.from(labels.keys());
const clock = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23',
});
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

function dateOf(raw: string) {
  const n = Number(raw);
  const date = new Date(Number.isFinite(n) ? (n < 1e11 ? Math.round(n * 1000) : n) : Date.parse(raw));
  if (raw.trim() && Number.isFinite(date.getTime())) return date;
}

function cell(key: string, raw: string, expanded: boolean, sample: boolean) {
  if (!raw) return '—';
  const n = Number(raw);
  if (key === '_time') {
    const date = dateOf(raw);
    if (date) return <time dateTime={date.toISOString()} title={date.toISOString()}>
      {day.format(date)} {clock.format(date)}
    </time>;
  }
  if ((key === 'duration_ms' || key === 'p95_ms') && Number.isFinite(n) && n >= 0) {
    return <span title={raw + ' ms'} className={s.number}>{formatDurationUs(n * 1000)}</span>;
  }
  if (sample && key === 'status_code' && /^[012]$/.test(raw)) {
    return <span title={'OTel span status ' + raw} className={n === 2 ? s.error : n === 0 ? s.muted : undefined}>
      {['Unset', 'OK', 'Error'][n]}
    </span>;
  }
  if (key.endsWith('_id')) {
    return <code title={raw}>{!expanded && raw.length > 14 ? raw.slice(0, 8) + '…' + raw.slice(-4) : raw}</code>;
  }
  if (!expanded && (key === 'operation' || key === 'name') && raw.length > 32) {
    const method = raw.match(/^[\w.]+\.([\w]+\/[\w]+)$/)?.[1];
    return <span title={raw}>{method && method.length < 32 ? method : raw.slice(0, 9) + '…' + raw.slice(-21)}</span>;
  }
  return <span title={raw}>{raw}</span>;
}

function bound(value: string) {
  return /^\d{10}$/.test(value) ? dateOf(value)?.toLocaleString() ?? value : value;
}

// APM-specific projection of measured rows. Keep Search and trace IDs as
// data, never as React keys or URLs. Preserve the original query for review.
export default function SearchEvidenceCard({ ui }: { ui: RunSearchUi }) {
  const [expanded, setExpanded] = useState(false);
  const shown = ui.rows.slice(0, DEFAULT_MAX_ROWS);
  const fields = inferColumns(shown);
  const sample = fields.includes('trace_id') && (fields.includes('name') || fields.includes('operation'));
  const keys = [...order.filter(k => fields.includes(k)), ...fields.filter(k => !labels.has(k))];
  const columns = keys.map((key, i) => ({
    id: `field${i}` as const,
    label: key === 'status_code' && !sample ? 'Status' : labels.get(key) ?? key.replaceAll('_', ' '),
    render: (value: unknown) => cell(key, formatCell(value), expanded, sample),
  }));
  const items: ({ id: number } & Record<`field${number}`, unknown>)[] = shown.map((row, id) => ({
    id, ...Object.fromEntries(keys.map((key, i) => ['field' + i, row[key]])),
  }));
  const total = Math.max(ui.rowCount, ui.rows.length);
  const title = sample && ui.description === 'Search evidence' ? 'Request sample' : ui.description || 'Search evidence';
  return (
    <section className={s.card} aria-label={title}>
      <div className={s.header}>
        <strong>{title}</strong>
        <span className={s.muted}>{bound(ui.earliest)} to {bound(ui.latest)} · {total} {total === 1 ? 'row' : 'rows'}
          {ui.durationMs > 0 && ' · ' + formatDurationUs(ui.durationMs * 1000)}</span>
        {keys.some(key => key.endsWith('_id') || key === 'name' || key === 'operation') &&
          <Button size="sm" variant="tertiary" onClick={() => setExpanded(v => !v)} aria-pressed={expanded}>
            {expanded ? 'Compact values' : 'Full values'}
          </Button>}
      </div>
      <div className={s.scroll}>
        <Table aria-label="Query results" density="tight" appearance="flat"
          columns={columns} items={items} visibleColumns={columns.map(c => c.id)} />
      </div>
      {total > shown.length && <span className={s.muted}>Showing {shown.length} of {total} rows</span>}
      <details><summary>View query</summary><pre>{ui.query}</pre></details>
    </section>
  );
}
