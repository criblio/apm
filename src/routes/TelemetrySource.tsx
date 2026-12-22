import { useEffect, useRef, useState } from 'react';
import { Button, TextField } from '@capra/core';
import { sourceCollection, validDataset, type Application } from '../api/applications';
import { apiUrl } from '../api/cribl';
import collector from '../../docs/otel-collector.yaml?raw';
import s from './SettingsPage.module.css';

export function ConnectTelemetry() {
  return <details className={s.connect}>
    <summary>Connect an OpenTelemetry agent or Collector</summary>
    <ol>
      <li>In Cribl Search, create a dataset on a Lakehouse Engine. Confirm the engine
        serving <code>metrics</code> is ready.</li>
      <li>Open <strong>Search → Data → Add Source → OpenTelemetry</strong>.
        Use gRPC with TLS and token authentication. Choose <strong>Logs</strong> for
        spans or <strong>Both Logs and Metrics</strong> to include native metrics.
        Route spans to your dataset with a dataset rule.</li>
      <li>Point the Collector exporter at the Source address and port. Set a distinct
        <code> service.name</code> per application and send a request through it.</li>
    </ol>
    <p><a target="_blank" rel="noopener noreferrer" href="https://github.com/criblio/apm/blob/149527fa9363955267a2398f320cdfffbd9ed90e/docs/connect-opentelemetry.md">
      Collector quickstart and agent settings ↗</a> · <a target="_blank" rel="noopener noreferrer"
        href="https://docs.cribl.io/search/source-opentelemetry/">Cribl Search source guide ↗</a></p>
    <details>
      <summary>Example Collector configuration</summary>
      <p>For a Collector running alongside your app. Supply the endpoint and token through the Collector environment.
        Keep credentials out of APM. Older Collectors may call the exporter <code>otlp</code>.</p>
      <pre tabIndex={0}>{collector}</pre>
    </details>
  </details>;
}

type Props = {
  kind?: Application['kind'];
  draft: string;
  saving: boolean;
  eventDataset?: string;
  onChange: (value: string) => void;
};

export function TelemetrySource({ kind = 'dataset', draft, saving, eventDataset, onChange }: Props) {
  const view = kind === 'view';
  const noun = view ? 'Dataset Views' : 'datasets';
  const singular = view ? 'Dataset View' : 'dataset';
  const [sources, setSources] = useState<string[]>();
  const [next, setNext] = useState<number>();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const valid = validDataset(draft.trim(), kind);

  // Listing depends on the member's own access. A known ID still works
  // with only the app's individual dataset GET grant.
  async function browse(offset = 0) {
    if (sources && !offset) { setOpen(!open); return; }
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setMessage('');
    try {
      const response = await fetch(apiUrl().replace(/\/$/, '') + sourceCollection(kind) + '?offset=' + offset + '&limit=100',
        { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
      if (response.status === 403) {
        if (!controller.signal.aborted) setMessage('Access denied listing ' + noun + '. Enter a ' + singular + ' ID or ask an administrator for list access.');
        return;
      }
      if (!response.ok) throw Error();
      const { items, totalCount, offset: actual } = await response.json();
      if (!Array.isArray(items) || (actual !== undefined && actual !== offset)) throw Error();
      const ids = items.filter(row => typeof row?.id === 'string' && validDataset(row.id, kind) && row.id !== eventDataset &&
        !row.engineDeleted && row.managedBy !== 'lhe_metrics')
        .map(row => row.id as string).sort();
      if (controller.signal.aborted) return;
      const more = items.length && (typeof totalCount === 'number' ? totalCount > offset + items.length : items.length === 100);
      setNext(more ? offset + items.length : undefined);
      if (!ids.length) setMessage('No eligible ' + noun + ' on this page. Enter a ' + singular + ' ID from Search.');
      if (ids.length || more) {
        setSources(previous => [...new Set([...(previous ?? []), ...ids])]);
        setOpen(true);
      }
    } catch {
      if (!controller.signal.aborted) setMessage('Could not list ' + noun + '. Enter a ' + singular + ' ID or retry.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return <div className={s.field}>
    <div className={s.sourceRow}>
      <TextField label={view ? 'Dataset View ID' : 'Dataset name'} id="dataset-input" disabled={saving} maxLength={128}
        aria-invalid={!valid} type="text" value={draft} onChange={onChange}
        placeholder={view ? 'Dataset View ID' : 'Dataset ID'} spellCheck={false} autoCapitalize="none" autoComplete="off" />
      <Button variant="secondary" disabled={saving || pending} aria-expanded={open} onClick={() => void browse()}>
        {pending ? 'Loading…' : (open ? 'Hide ' : 'Browse ') + noun}
      </Button>
    </div>
    {!valid && draft.trim() && <div className={s.fieldHelp} role="alert">
      {/^metrics(?:_|$)/i.test(draft.trim()) ? 'Choose the span dataset. Metrics use a separate dataset.'
        : view ? 'Use letters, numbers and underscores. The suffix _view is reserved.'
        : 'Use letters, numbers, underscores and hyphens. Choose a telemetry dataset.'}
    </div>}
    {message && <p role="status" className={s.fieldHelp}>{message}</p>}
    {open && <div className={s.suggestions} role="group" aria-label={'Available ' + noun}>
      {sources?.map(id => <button key={id} type="button" aria-pressed={id === draft}
        className={s.suggestion} disabled={saving || pending} onClick={() => {
          onChange(id);
          setOpen(false);
          document.getElementById('dataset-input')?.focus();
        }}>{id}</button>)}
      {next !== undefined && <Button size="sm" variant="secondary" disabled={saving || pending}
        onClick={() => void browse(next)}>{'More ' + noun}</Button>}
    </div>}
  </div>;
}
