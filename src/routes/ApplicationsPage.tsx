import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useMatch, useNavigate, useParams } from 'react-router-dom';
import { Breadcrumb, Breadcrumbs, Button, defineColumns, PageHeader, Table, TextField, ToggleButtonGroup } from '@capra/core';
import { useDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import { useStore } from '@criblio/app-utils/store';
import {
  applicationList, confirmRegistration, installedApplication, registration, replacePreview, reserveMonitoring, REGISTRY_KEY, validDataset, verifySource,
  type Application, type Binding, type Registry,
} from '../api/applications';
import { eventDatasetStore } from '../api/eventDataset';
import { hasSavedSource } from '../api/appSettings';
import { useApplicationRegistry } from '../hooks/useApplicationRegistry';
import CopyAppLink from '../components/CopyAppLink';
import { newQueryGeneration } from '../api/queryGeneration';
import { APPLICATIONS_PATH, MAPPED_PATH, applicationPath, mappedPath, signalPath, CONFIGURATION_PATH, SETUP_PATH, installationLink } from './paths';
import { monitoringPath } from '../api/applicationScope';
import StartOver from './StartOver';
import { TelemetrySource } from './TelemetrySource';
import TelemetryPreview from './TelemetryPreview';
import { useSetupInventory } from './useSetupInventory';
import s from './ApplicationsPage.module.css';
import MapTelemetry from './MapTelemetry';
import { MappedSignals } from './SignalResults';
import ApplicationSources from './ApplicationSources';
import { activeLinks, readSources, type SourceBook } from '../api/mappedSignals';

type Edit = { current?: Application };
type Change = ReturnType<typeof registration>;

function ApplicationForm({ registry, binding, current, onCancel, onSaved }: Edit & {
  registry: Registry; binding: Binding; onCancel: () => void; onSaved: (next: Registry, name: string) => void;
}) {
  const navigate = useNavigate();
  const installed = current?.id === installedApplication(binding).id;
  const [name, setName] = useState(current?.name ?? '');
  const [kind, setKind] = useState<Application['kind']>(current?.kind ?? 'dataset');
  const [dataset, setDataset] = useState(current?.dataset ?? '');
  const [change, setChange] = useState<Change>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const changing = !!current && (current.dataset !== dataset.trim() || current.kind !== kind);
  const reset = installed && changing;
  const conflict = reset && registry.applications.some(row => row.id !== current?.id && row.dataset === dataset.trim());
  const valid = validDataset(dataset.trim(), kind) && binding.eventDataset !== dataset.trim();

  const showReset = reset && valid && kind === 'dataset' && !conflict;
  const reserve = !!change?.row.monitoring && !current?.monitoring;

  function review() {
    setError('');
    try {
      const draft = { name, dataset, kind };
      setChange(current && changing ? replacePreview(registry, binding, current, draft)
        : registration(registry, binding, draft, current?.id));
    } catch (e) { setError((e as Error).message); }
  }

  async function save() {
    if (!change || controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    try {
      const next = await confirmRegistration(registry, binding, change,
        AbortSignal.any([request.signal, AbortSignal.timeout(16_000)]));
      if (!request.signal.aborted) onSaved(next, change.row.name);
    } catch (e) {
      if (!request.signal.aborted) {
        setError(e instanceof Error && e.name === 'Error' ? e.message :
          'Could not verify this application. Reload Applications and check your access to Search and app storage.');
        setChange(undefined);
      }
    } finally {
      controller.current = null;
      setBusy(false);
    }
  }

  return <section className={s.card} aria-labelledby="application-editor">
    <h2 id="application-editor">{current ? current.name + ' settings' : 'Add application'}</h2>
    {current && !change && !changing && <div className={s.lead}>
      <Link to={applicationPath(current.id)+'/sources'}>Data sources</Link>
      <span>Inspect and edit mappings for logs, metrics and traces.</span>
    </div>}
    {reserve && current ? <p role="status">Reserve monitoring for <strong>{current.name}</strong> on <code>{current.dataset}</code> in
      {' '}<code>{REGISTRY_KEY}</code> for everyone? This locks the source to this application. Open it to review
      event storage, Search workload and creation of schedules separately. Nothing starts automatically.</p>
    : change && changing && current ? <p role="status">
      Replace <strong>{current.name}</strong> (<code>{current.dataset}</code>) with <strong>{change.row.name}</strong>
      {' '}(<code>{change.row.dataset}</code>) in <code>{REGISTRY_KEY}</code> for everyone?
      This permanently retires the old preview and its links. Previews have no stored monitoring history.
      Both sources stay intact. This cannot be undone.
    </p> : change ? <p role="status">
      {current ? <>Rename <strong>{current.name}</strong> to <strong>{change.row.name}</strong></>
        : <>Add <strong>{change.row.name}</strong> for {kind === 'view' ? 'Dataset View' : 'dataset'} <code>{change.row.dataset}</code></>}
      {' '}in <code>{REGISTRY_KEY}</code> for everyone using APM?
      {' '}{current ? 'Links and the source stay the same.' : 'This enables on-demand previews only.'}
      {' '}Existing searches and history stay in place.
    </p> : <>
      {current && <p>{installed ? 'Installed' : current.monitoring ? 'Monitoring' : 'Preview'} · Current source <code>{current.dataset}</code></p>}
      <TextField label="Application name" value={name} maxLength={80} onChange={setName} autoFocus disabled={busy || reset} />
      {installed && !changing && <Link to={CONFIGURATION_PATH}>Monitoring settings</Link>}
      {current?.monitoring ? <a href={installationLink(monitoringPath(current.id) + CONFIGURATION_PATH)} target="_top">
        Monitoring settings and source change</a> : <>
      <ToggleButtonGroup aria-label="Source type" selectionMode="single" disallowEmptySelection
        disabled={busy}
        selectedKeys={new Set([kind])} onSelectionChange={keys => {
          setKind([...keys][0] === 'view' ? 'view' : 'dataset');
          setDataset('');
          setError('');
        }} items={[{ key: 'dataset', text: 'Dataset' }, { key: 'view', text: 'Dataset View' }]} />
      <TelemetrySource key={kind} kind={kind} draft={dataset} onChange={value => { setError(''); setDataset(value); }}
        saving={busy} eventDataset={binding.eventDataset} />
      {!current && <p>Use an existing Search {kind === 'view' ? 'view' : 'dataset'} with OpenTelemetry spans.
        Application names and source IDs are shared. Keep secrets out of both.</p>}
      {installed && !changing && <p>Changing datasets permanently resets this application’s monitoring history.
        Rename it separately to keep the current data and links.</p>}
      {reset && kind === 'view' && <p role="status">Dataset Views are available for previews only. Choose a dataset for continuous monitoring.</p>}
      {conflict && <p role="alert">This source already belongs to an application.</p>}
      {showReset && <StartOver key={dataset.trim()} previous={binding}
        installed={binding.dataset} selected={dataset.trim()} saving={busy} onSaving={setBusy}
        onCancel={() => setDataset(binding.dataset)} onComplete={() => navigate(SETUP_PATH)} />}
      {!installed && current?.kind === 'dataset' && !changing && name === current.name &&
        <Button variant="secondary" onClick={() => {
          try { setError(''); setChange(reserveMonitoring(registry, current)); }
          catch (e) { setError(e instanceof Error ? e.message : 'Check monitoring capacity.'); }
        }}>Set up monitoring</Button>}
      </>}
    </>}
    {error && <p role="alert">{error}</p>}
    {!showReset && <div className={s.actions}>
      <Button variant="secondary" onClick={onCancel} disabled={busy}>Cancel</Button>
      {change ? <Button variant="primary" appearance={changing ? 'danger' : undefined} onClick={() => void save()} disabled={busy}>
        {busy ? 'Verifying…' : reserve ? 'Confirm monitoring setup' : changing ? 'Replace preview' : current ? 'Confirm rename' : 'Confirm addition'}
      </Button> : <Button variant="primary" disabled={reset || !name.trim() || !valid || (!changing && current?.name === name.trim())} onClick={review}>
        {changing ? 'Review source change' : current ? 'Review rename' : 'Review application'}
      </Button>}
    </div>}
  </section>;
}

function ApplicationPreview({ app }: { app: Application }) {
  const [source, setSource] = useState<Awaited<ReturnType<typeof verifySource>>>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [book, setBook] = useState<SourceBook>();
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    void (async () => {
      if (app.kind === 'view') {
        const sources = await readSources(app,signal);
        if (controller.signal.aborted) return;
        if (sources.some(s => s.revisions[0].view === app.dataset)) {
          setBook(sources);
          return;
        }
      }
      const metadata = await verifySource(app, signal);
      if (!controller.signal.aborted) setSource(metadata);
    })().catch(e => {
      if (!controller.signal.aborted) setError(e instanceof Error && e.name === 'Error' ? e.message :
        'Could not verify source access. Check Search and retry.');
    });
    return () => controller.abort();
  }, [app, retry]);

  const links = activeLinks(book ?? []);
  const primaryLink = links[0];
  if (book && !primaryLink) return <Navigate replace to={applicationPath(app.id)+'/sources'} />;
  if (primaryLink) return <Navigate replace to={links.length > 1
    ? mappedPath(app.id, primaryLink.view, 'services') : signalPath(app.id, primaryLink)} />;

  return <section className={s.card} aria-label="Application preview">
    <div className={s.lead}>
      <div><h2>{app.name}</h2><p>{app.kind === 'view' ? 'Dataset View' : 'Dataset'} · <code>{app.dataset}</code></p></div>
      <CopyAppLink subject="application" path={applicationPath(app.id)} />
    </div>
    <p><strong>Preview only.</strong> Check recent spans and inspect a trace.{' '}
      {app.kind === 'view' ? 'Continuous monitoring for views is still under evaluation.'
        : 'To enable monitoring, open this application’s settings.'}</p>
    {source?.restrictedTime && <p role="status">This view limits the time range. Search can return only the overlap
      with the selected window. Ask the view maintainer to check its time bounds if data is missing.</p>}
    {error ? <><p role="alert">{error}</p><Button variant="secondary"
      onClick={() => { setError(''); setRetry(n => n + 1); }}>Retry access check</Button></>
      : source ? <TelemetryPreview dataset={app.dataset} active={false} registered view={app.kind === 'view'} />
      : <p role="status">Checking source access…</p>}
  </section>;
}

function ApplicationDirectory({ binding, id }: { binding: Binding; id?: string }) {
  const { registry, setRegistry, failed, refresh } = useApplicationRegistry();
  const apps = useMemo(() => registry ? applicationList(registry, binding) : [], [registry, binding]);
  const [edit, setEdit] = useState<Edit>();
  const [mapping, setMapping] = useState<{service?: string}>();
  const navigate = useNavigate();
  const mapped = useMatch(MAPPED_PATH);
  const { '*': extra } = useParams();
  const [notice, setNotice] = useState('');
  useEffect(() => { newQueryGeneration(); }, []);

  if (failed) return <div><p role="alert">Could not read the application registry. Check KV access and the saved registry format.</p>
    <Button variant="secondary" onClick={refresh}>Retry registry</Button></div>;
  if (!registry) return <p role="status">Loading applications…</p>;
  const primary = apps[0];
  if (id) {
    const app = apps.find(item => item.id === id);
    if (!app) return <p role="alert">Application unavailable. Check the link or choose another application.</p>;
    if (mapped || extra === 'signals' || extra === 'sources') {
      if (app !== primary && (app.dataset === binding.dataset || app.dataset === binding.eventDataset)) {
        return <p role="alert">This source conflicts with the installed application. Check Configuration.</p>;
      }
      if (extra === 'sources') return <ApplicationSources key={app.id} app={app} binding={binding} registry={registry} />;
      return mapping ? <MapTelemetry binding={binding} registry={registry}
        destination={{ id: app.id, name: app.name, service: mapping.service }}
        close={() => setMapping(undefined)}
        saved={(target, link) => {
          setMapping(undefined);
          const params = target.id === app.id && mapping.service ? '?' + new URLSearchParams({ service:mapping.service }) : '';
          navigate(mappedPath(target.id,link.view,'services') + params, { state: { linked: true } });
        }} />
        : <MappedSignals key={app.id} app={app} add={service => setMapping({service})} />;
    }
    if (app === primary) return <Navigate to="/" replace />;
    if (app.monitoring) return <a href={installationLink(monitoringPath(app.id) + '/')} target="_top">Open monitoring for {app.name}</a>;
    if (app.dataset === binding.dataset || app.dataset === binding.eventDataset) {
      return <p role="alert">The source now belongs to the installed application. Review Configuration before continuing.</p>;
    }
    return <ApplicationPreview app={app} />;
  }

  if (mapping) return <MapTelemetry binding={binding} registry={registry} close={() => setMapping(undefined)}
    saved={(app, link) => navigate(signalPath(app.id, link), { state: { linked: true } })} />;

  const columns = defineColumns<Application>([
    { id: 'name', label: 'Application', render: (name, app) => <Button size="sm" variant="tertiary"
      onClick={() => { setNotice(''); setEdit({ current: app }); }}>{name}</Button> },
    { id: 'dataset', label: 'Source', render: (dataset, app) => <>{dataset}{app.kind === 'view' ? ' · View' : ''}</> },
    { id: 'kind', label: 'Mode', render: (_, app) => app.id === primary.id ? 'Installed' : app.monitoring ? 'Monitoring' : 'Preview' },
    { id: 'id', label: 'Actions', render: (_, app) => <div className={s.actions}>
      <Button size="sm" variant="tertiary" aria-label={'Data sources for ' + app.name}
        onClick={() => navigate(applicationPath(app.id) + '/sources')}>Data sources</Button>
      {app.monitoring
      ? <a href={installationLink(monitoringPath(app.id) + '/')} target="_top" aria-label={'Open ' + app.name}>Open</a>
      : <Link to={applicationPath(app.id)}
      aria-label={'Open ' + app.name}>{app.id === primary.id ? 'Open' : 'Open preview'}</Link>}</div> },
  ]);
  return <>
    <div className={s.lead}>
      {!edit && <p>Select an application name to edit its settings. Use Open to switch this tab.</p>}
      {!edit && <div className={s.actions}>
        <Button variant="secondary" onClick={() => { setMapping({}); setNotice(''); }}>Map telemetry</Button>
        <Button variant="primary" onClick={() => { setEdit({}); setNotice(''); }}>Add application</Button>
      </div>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {edit ? <ApplicationForm registry={registry} binding={binding} current={edit.current}
      onCancel={() => setEdit(undefined)} onSaved={(next, name) => {
        setRegistry(next);
        const reserved = edit.current && !edit.current.monitoring &&
          next.applications.some(app => app.id === edit.current?.id && app.monitoring);
        setNotice(reserved ? 'Choose Open for ' + name + ' to finish monitoring setup.'
          : edit.current ? 'Saved settings for ' + name + '.' : 'Added ' + name + '. Choose Open preview to inspect traces.');
        setEdit(undefined);
      }} /> : <>
      <div className={s.scroll}>
        <Table aria-label="Registered applications" columns={columns} items={apps}
          visibleColumns={columns.map(col => col.id)} appearance="flat" />
      </div>
      <p>Preview applications use on-demand searches. They do not run schedules or generate alerts.
        Application selection does not change access permissions.</p>
    </>}
  </>;
}

export default function ApplicationsPage() {
  const { applicationId, '*': extra } = useParams();
  const mapped = useMatch(MAPPED_PATH);
  const dataset = useDataset();
  const eventDataset = useStore(eventDatasetStore);
  const binding = useMemo(() => ({ dataset, eventDataset }), [dataset, eventDataset]);
  const loadError = useDatasetLoadError();
  const saved = useStore(hasSavedSource);
  // A legacy CLI installation can have existing searches without settings.
  const { inventory, problem } = useSetupInventory(!saved && !loadError && (!extra || !!mapped || extra === 'signals' || extra === 'sources'), dataset, 0);
  return <>
    <div className={s.header}>
      <PageHeader breadcrumbs={<Breadcrumbs><Breadcrumb>Applications</Breadcrumb></Breadcrumbs>}
        actions={applicationId && <Link to={APPLICATIONS_PATH}>Switch application</Link>} />
    </div>
    <div className={s.grid}>
      {loadError || problem ? <p role="alert">Could not verify the installed application. Check Configuration and reload.</p>
        : extra && !mapped && extra !== 'signals' && extra !== 'sources' ? <p role="alert">This application link is unavailable. Choose another application.</p>
        : !saved && !inventory ? <p role="status">Checking the installed application…</p>
        : inventory?.fresh ? <p>Connect your first application before adding another. <Link to={SETUP_PATH}>Open setup guide</Link></p>
        : <ApplicationDirectory key={JSON.stringify([dataset, eventDataset, applicationId])} id={applicationId}
          binding={binding} />}
    </div>
  </>;
}
