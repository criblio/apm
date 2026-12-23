import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, SelectField } from '@capra/core';
import CopyAppLink from '../components/CopyAppLink';
import { toJaegerTraces } from '../api/transform';
import { previewError, previewSource, previewTrace, sampleKey, sampleLabel } from '../api/setupPreview';
import { measureView } from '../api/viewCoverage';
import { runQuery } from '../api/cribl';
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

type Measurement = Awaited<ReturnType<typeof measureView>>;
function ViewResult({ result }: { result: Measurement }) {
  switch (result.state) {
    case 'empty': return <p>No events returned. Check ingestion and the time range saved on the view.</p>;
    case 'time': return <p>Check that the view retains <code>_time</code> in seconds on every event.</p>;
    case 'changed': return <p>The overlapping windows disagree. Retry after ingestion settles and check the view’s time filters.</p>;
    case 'partial': return <p>Only part of the interval returned data. Check traffic and the view’s time range before comparing trends.</p>;
    case 'consistent': {
      const { events, connected, spans } = result.outer;
      return <>
        <p>Both time windows agree on the last 5 minutes. The full 10 minutes contained {events.toLocaleString()} events.</p>
        {spans ? <p><strong>{connected.toLocaleString()} of {spans.toLocaleString()} spans</strong> have service, operation, kind,
          timing and trace fields. {connected < spans && 'Check missing fields in the view projection.'}</p>
          : <p>No span timestamps returned. Preserve start_time_unix_nano and end_time_unix_nano in the view.</p>}
      </>;
    }
  }
}

// Remount on a source change. A previous sample must never become the
// evidence for another dataset or link into the wrong active workspace.
export default function TelemetryPreview({ dataset, active, registered = false, view = false, verifyAccess, service, range }: {
  service?: string; range?: string;
  verifyAccess?: (signal: AbortSignal) => Promise<unknown>;
  dataset: string; active: boolean; registered?: boolean; view?: boolean;
}) {
  const [started] = useState(() => Date.now());
  const [elapsed, setElapsed] = useState(0);
  const current = useRef<AbortController | null>(null);
  const [sample, setSample] = useState<Awaited<ReturnType<typeof previewSource>>>();
  const [path, setPath] = useState<Awaited<ReturnType<typeof previewTrace>>>();
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [measurement, setMeasurement] = useState<{ end: number; result: Measurement }>();
  useEffect(() => () => current.current?.abort(), []);

  async function check(action: 15 | 60 | 360 | 1440 | 'trace' | 'coverage') {
    if (!dataset || current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setError('');
    setPending(action === 'trace' ? 'Loading the sample trace…'
      : action === 'coverage' ? 'Checking view timestamps and span fields…' : 'Checking recent spans…');
    try {
      if (verifyAccess) await verifyAccess(AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
      if (action === 'coverage') {
        const end = Math.floor(Date.now() / 60_000) * 60 - 120;
        const result = await measureView(dataset, { start: end - 600, end }, (query, range) => {
          controller.signal.throwIfAborted();
          return runQuery(query, String(range.start), String(range.end), 1, controller.signal);
        });
        if (!controller.signal.aborted) setMeasurement({ end, result });
        return;
      }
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
        const result = await previewSource(dataset, action, controller.signal, service);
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
  const tracePath = focus && '/trace/' + focus.trace + '?at=' + Math.floor(focus.time);
  const span = path?.trace.spans.find(row => row.spanID === selected);
  return <div className={s.preview}>
    <div className={s.actions}>
      <Button variant="secondary" size="sm" disabled={!dataset || !!pending} onClick={() => void check(15)}>Check last 15 minutes</Button>
      <Button variant="secondary" size="sm" disabled={!dataset || !!pending} onClick={() => void check(60)}>Check last hour</Button>
      {service && (range === '-6h' || range === '-24h') &&
        <Button variant="secondary" size="sm" disabled={!!pending} onClick={() => void check(range === '-6h' ? 360 : 1440)}>
          {'Check last '+range.slice(1)}</Button>}
      {view && <Button variant="secondary" size="sm" disabled={!dataset || !!pending}
        onClick={() => void check('coverage')}>Check view coverage</Button>}
    </div>
    {service && <p>Sampling spans from <strong>{service}</strong>. Opening a trace includes related services in this view.</p>}
    <p>Check up to 100 spans{!registered && ' before saving'}. Look for your service and preview a trace. These checks use Search capacity.</p>
    {pending && <p role="status">{pending}</p>}
    {view && <p>Coverage compares two overlapping searches of this view. It checks timestamps and span fields without reading the underlying dataset directly.</p>}
    {error && <p role="alert" className={s.problem}>{error} {(sample || measurement) && 'Previous results may be stale.'}</p>}
    {measurement && <div role="status" className={s.result}>
      <strong>View coverage · 10 min ending {new Date(measurement.end * 1000).toLocaleTimeString(undefined, { timeZoneName: 'short' })}</strong>
      <ViewResult result={measurement.result} />
    </div>}
    {sample && <div role="status" className={s.result}>
      <strong>{dataset} · {sample.minutes} min ending {new Date(sample.end * 1000).toLocaleTimeString(undefined, { timeZoneName: 'short' })}</strong>
      {!sample.total && !sample.issues.length && <p>No {service ? 'matching spans' : 'events'} returned. Check ingestion, the dataset and the time window.</p>}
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
        {registered && sample.examples.length > 1 && <SelectField label="Sampled service"
          items={sample.examples.map(row => ({ id: sampleKey(row), label: sampleLabel(row) }))}
          value={sampleKey(focus)} disabled={!!pending} onChange={key => {
            const example = sample.examples.find(row => sampleKey(row) === key);
            if (!example) return;
            setError('');
            setPath(undefined);
            setSample({ ...sample, focus: example });
          }} />}
        <p>Sample from <strong>{sampleLabel(focus)}</strong> · <code>{focus.trace}</code></p>
        <div className={s.actions}>
          {!path && <Button size="sm" variant="secondary" disabled={!!pending} onClick={() => void check('trace')}>Preview trace</Button>}
          {active && tracePath && <>
            <Link to={'/service/' + encodeURIComponent(focus.service)}>Open service</Link>
            <Link to={tracePath}>Open trace</Link>
            <CopyAppLink key={tracePath} path={tracePath} subject="trace" />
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
    {!registered && <ExampleTrace />}
    <details><summary>Which fields matter?</summary>
      <p>APM needs a service name, span kind, operation, trace and span IDs, and start and end times in nanoseconds.
      Child spans need a parent ID. Logs, session IDs and infrastructure labels add context when available.</p>
    </details>
  </div>;
}
