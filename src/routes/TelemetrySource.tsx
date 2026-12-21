import { useEffect, useRef, useState } from 'react';
import { Button, TextField } from '@capra/core';
import { validSource } from '../api/setupPreview';
import { apiUrl } from '../api/cribl';
import { DEFAULT_EVENT_DATASET } from '../api/eventDataset';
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
  draft: string;
  saving: boolean;
  eventDataset?: string;
  onChange: (value: string) => void;
};

export function TelemetrySource({ draft, saving, eventDataset, onChange }: Props) {
  const [sources, setSources] = useState<string[]>();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const valid = validSource(draft.trim());

  // Listing depends on the member's own access. A known ID still works
  // with only the app's individual dataset GET grant.
  async function browse() {
    if (sources) { setOpen(!open); return; }
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setMessage('');
    try {
      const response = await fetch(apiUrl().replace(/\/$/, '') + '/m/default_search/search/datasets?offset=0&limit=100',
        { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
      if (!response.ok) throw Error();
      const { items, totalCount } = await response.json();
      if (!Array.isArray(items)) throw Error();
      const ids = items.filter(row => typeof row?.id === 'string' && validSource(row.id) &&
        row.id !== eventDataset && row.id !== DEFAULT_EVENT_DATASET && !/^apm_events_r[a-f0-9]{16}$/.test(row.id) &&
        !row.engineDeleted && row.managedBy !== 'lhe_metrics')
        .map(row => row.id as string).sort();
      if (controller.signal.aborted) return;
      if (!ids.length) setMessage('No source suggestions on this page. Enter a dataset ID from Search.');
      else {
        setSources([...new Set(ids)]);
        setOpen(true);
        if (totalCount > items.length || items.length === 100) setMessage('Showing the first page. Enter another dataset ID directly.');
      }
    } catch {
      if (!controller.signal.aborted) setMessage('Could not list datasets. Enter a dataset ID or ask a Search administrator for list access.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return <div className={s.field}>
    <div className={s.sourceRow}>
      <TextField label="Dataset name" id="dataset-input" disabled={saving} maxLength={128}
        aria-invalid={!valid} type="text" value={draft} onChange={onChange}
        placeholder="Dataset ID" spellCheck={false} autoCapitalize="none" autoComplete="off" />
      <Button variant="secondary" disabled={saving || pending} aria-expanded={open} onClick={browse}>
        {pending ? 'Loading…' : open ? 'Hide datasets' : 'Browse datasets'}
      </Button>
    </div>
    {!valid && draft.trim() && <div className={s.fieldHelp} role="alert">
      {/^metrics(?:_|$)/i.test(draft.trim()) ? 'Choose the span dataset. Metrics use a separate dataset.'
        : 'Use letters, numbers, underscores and hyphens.'}
    </div>}
    {message && <p role="status" className={s.fieldHelp}>{message}</p>}
    {open && <div className={s.suggestions} role="group" aria-label="Available datasets">
      {sources?.map(id => <button key={id} type="button" aria-pressed={id === draft}
        className={s.suggestion} disabled={saving} onClick={() => {
          onChange(id);
          setOpen(false);
          document.getElementById('dataset-input')?.focus();
        }}>{id}</button>)}
    </div>}
  </div>;
}
