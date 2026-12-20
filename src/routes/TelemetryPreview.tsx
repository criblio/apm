import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, TextArea } from '@capra/core';
import { apiUrl } from '../api/cribl';
import { appLink } from './paths';
import { toJaegerTraces } from '../api/transform';
import { previewError, previewSource, previewTrace } from '../api/setupPreview';
import SpanTree from '../components/SpanTree';
import { formatDurationUs } from '../utils/spans';
import s from './SetupGuide.module.css';

function ExampleTrace() {
  const [selected, setSelected] = useState<string | null>(null);
  const [trace] = toJaegerTraces([
    { service_name: 'reservations', name: 'POST /reserve', kind: 2, span_id: '1'.repeat(16),
      start_time_unix_nano: '1700000000000000000', end_time_unix_nano: '1700000000140000000' },
    { service_name: 'inventory', name: 'Check stock', kind: 2, span_id: '2'.repeat(16),
      parent_span_id: '1'.repeat(16), start_time_unix_nano: '1700000000010000000', end_time_unix_nano: '1700000000130000000' },
  ].map(row => ({ ...row, trace_id: 'a'.repeat(32) })));
  const span = trace.spans.find(row => row.spanID === selected);
  return <details>
    <summary>Try an example without connecting data</summary>
    <p><strong>Synthetic trace</strong> · This local example never contacts Search or counts toward readiness.
      Reservations spent 120 of 140 ms waiting for inventory. Select either span to inspect its duration.</p>
    <div className={s.waterfall} tabIndex={0} role="region" aria-label="Synthetic example">
      <SpanTree trace={trace} selectedSpanId={selected} onSelect={setSelected} />
    </div>
    {span && <p>{span.operationName} · {formatDurationUs(span.duration)}</p>}
  </details>;
}

function TraceActions({ path }: { path: string }) {
  const [message, setMessage] = useState('');
  async function copy() {
    const url = appLink(path, window.CRIBL_BASE_PATH ?? '/', new URL(apiUrl(), location.origin).origin);
    try {
      await navigator.clipboard.writeText(url);
      setMessage('Copied');
    } catch { setMessage(url); }
  }
  return <>
    <Link to={path}>Open trace</Link>
    <Button size="sm" variant="secondary" onClick={copy}>Copy trace link</Button>
    {message === 'Copied' ? <span role="status">Copied · Requires access to this app and dataset</span>
      : message && <TextArea label="Trace link to copy" readOnly value={message} rows={2} />}
  </>;
}

// Remount on a source change. A previous sample must never become the
// evidence for another dataset or link into the wrong active workspace.
export default function TelemetryPreview({ dataset, active }: { dataset: string; active: boolean }) {
  const [started] = useState(() => Date.now());
  const [elapsed, setElapsed] = useState(0);
  const current = useRef<AbortController | null>(null);
  const [sample, setSample] = useState<Awaited<ReturnType<typeof previewSource>>>();
  const [path, setPath] = useState<Awaited<ReturnType<typeof previewTrace>>>();
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  useEffect(() => () => current.current?.abort(), []);

  async function check(action: 15 | 60 | 'trace') {
    if (!dataset || current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setError('');
    setPending(action === 'trace' ? 'Loading the sample trace…' : 'Checking recent spans…');
    try {
      if (action === 'trace') {
        if (!sample?.focus) return;
        const result = await previewTrace(dataset, sample.focus, controller.signal);
        if (controller.signal.aborted) return;
        if (!result) {
          setError('Could not confirm the sampled span in this trace. Check the source again.');
          return;
        }
        setSelected(sample.focus.span);
        setElapsed(Math.max(1, Math.ceil((Date.now() - started) / 1000)));
        setPath(result);
      } else {
        const result = await previewSource(dataset, action, controller.signal);
        if (controller.signal.aborted) return;
        setSample(result);
        setPath(undefined);
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(previewError(err));
    } finally {
      current.current = null;
      if (!controller.signal.aborted) setPending('');
    }
  }
  const focus = sample?.focus;
  const span = path?.trace.spans.find(row => row.spanID === selected);
  return <div className={s.preview}>
    <div className={s.actions}>
      <Button variant="secondary" size="sm" disabled={!dataset || !!pending} onClick={() => void check(15)}>Check last 15 minutes</Button>
      <Button variant="secondary" size="sm" disabled={!dataset || !!pending} onClick={() => void check(60)}>Check last hour</Button>
    </div>
    <p>Check up to 100 spans before saving. Look for your service and preview a trace. These checks use Search capacity.</p>
    {pending && <p role="status">{pending}</p>}
    {error && <p role="alert" className={s.problem}>{error} {sample && 'Previous results may be stale.'}</p>}
    {sample && <div role="status" className={s.result}>
      <strong>{dataset} · {sample.minutes} min ending {new Date(sample.end * 1000).toLocaleTimeString(undefined, { timeZoneName: 'short' })}</strong>
      {!sample.total && !sample.issues.length && <p>No events returned. Check ingestion, the dataset and the time window.</p>}
      {!!sample.issues.length && <p>Check the OpenTelemetry fields for {sample.issues.join(', ')}.
        {sample.total === 0 ? ' Events arrived without span timestamps.' : ' Incomplete spans are excluded.'}</p>}
      {!!focus && <>
        <dl className={s.stats}>
          <div><dt>Usable spans</dt><dd>{sample.valid} / {sample.total}</dd></div>
          <div><dt>Sampled requests</dt><dd>{sample.requests}</dd></div>
          <div><dt>Services</dt><dd>{sample.services}</dd></div>
          <div><dt>Newest at check</dt><dd>{Math.max(0, Math.round(sample.end - sample.newest))}s ago</dd></div>
        </dl>
        {!sample.requests && <p>No server or consumer spans in this sample. Request charts may stay empty. Check span kind and inbound traffic.</p>}
        <p>Sample from <strong>{focus.service}</strong> · <code>{focus.trace}</code></p>
        <div className={s.actions}>
          {!path && <Button size="sm" variant="secondary" disabled={!!pending} onClick={() => void check('trace')}>Preview trace</Button>}
          {active && <>
            <Link to={'/service/' + encodeURIComponent(focus.service)}>Open service</Link>
            <TraceActions key={focus.trace} path={'/trace/' + focus.trace + '?at=' + Math.floor(focus.time)} />
          </>}
        </div>
      </>}
    </div>}
    {path && <>
      <p>{path.trace.spans.length} spans in a three-minute window around the sample. Preview ready {elapsed}s after selecting this source.
        {path.incomplete && ' Some spans may be missing or invalid.'} {path.trace.warnings?.join(' ')}</p>
      <div className={s.waterfall} tabIndex={0} role="region" aria-label="Sample trace">
        <SpanTree trace={path.trace} selectedSpanId={selected} onSelect={setSelected} />
      </div>
      {span && <p>{path.trace.processes[span.processID]?.serviceName} · {span.operationName} · {formatDurationUs(span.duration)}</p>}
    </>}
    <ExampleTrace />
    <details><summary>Which fields matter?</summary>
      <p>APM needs a service name, span kind, operation, trace and span IDs, and start and end times in nanoseconds.
      Child spans need a parent ID. Logs, session IDs and infrastructure labels add context when available.</p>
    </details>
  </div>;
}
