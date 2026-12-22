import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { Breadcrumb, Breadcrumbs, Button, defineColumns, PageHeader, Table, TextField, ToggleButtonGroup } from '@capra/core';
import { useDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import { useStore } from '@criblio/app-utils/store';
import {
  applicationList, confirmRegistration, registration, REGISTRY_KEY, verifySource,
  type Application, type Binding, type Registry,
} from '../api/applications';
import { eventDatasetStore } from '../api/eventDataset';
import { hasSavedSource } from '../api/appSettings';
import { useApplicationRegistry } from '../hooks/useApplicationRegistry';
import CopyAppLink from '../components/CopyAppLink';
import { newQueryGeneration } from '../api/queryGeneration';
import { APPLICATIONS_PATH, applicationPath, SETUP_PATH } from './paths';
import { TelemetrySource } from './TelemetrySource';
import TelemetryPreview from './TelemetryPreview';
import { useSetupInventory } from './useSetupInventory';
import s from './ApplicationsPage.module.css';

type Edit = { current?: Application };
type Change = ReturnType<typeof registration>;

function ApplicationForm({ registry, binding, current, onCancel, onSaved }: Edit & {
  registry: Registry; binding: Binding; onCancel: () => void; onSaved: (next: Registry, name: string) => void;
}) {
  const [name, setName] = useState(current?.name ?? '');
  const [kind, setKind] = useState<Application['kind']>(current?.kind ?? 'dataset');
  const [dataset, setDataset] = useState(current?.dataset ?? '');
  const [change, setChange] = useState<Change>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  function review() {
    setError('');
    try {
      setChange(registration(registry, binding, { name, dataset, kind }, current?.id));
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
    <h2 id="application-editor">{current ? 'Rename application' : 'Add application'}</h2>
    {change ? <p role="status">
      {current ? <>Rename <strong>{current.name}</strong> to <strong>{change.row.name}</strong></>
        : <>Add <strong>{change.row.name}</strong> for {kind === 'view' ? 'Dataset View' : 'dataset'} <code>{change.row.dataset}</code></>}
      {' '}in <code>{REGISTRY_KEY}</code> for everyone using APM?
      {' '}{current ? 'Links and the source stay the same.' : 'This enables on-demand previews only.'}
      {' '}Existing searches and history stay in place.
    </p> : <>
      <TextField label="Application name" value={name} maxLength={80} onChange={setName} autoFocus />
      {current ? <p>Source · <code>{current.dataset}</code></p> : <>
        <ToggleButtonGroup aria-label="Source type" selectionMode="single" disallowEmptySelection
          selectedKeys={new Set([kind])} onSelectionChange={keys => {
            setKind([...keys][0] === 'view' ? 'view' : 'dataset');
            setDataset('');
            setError('');
          }} items={[{ key: 'dataset', text: 'Dataset' }, { key: 'view', text: 'Dataset View' }]} />
        {kind === 'dataset' ? <TelemetrySource draft={dataset} onChange={setDataset} saving={busy} eventDataset={binding.eventDataset} />
          : <TextField label="Dataset View ID" value={dataset} onChange={setDataset} maxLength={128} />}
        <p>Use an existing Search {kind === 'view' ? 'view' : 'dataset'} with OpenTelemetry spans.
          Application names and source IDs are shared. Keep secrets out of both.</p>
      </>}
    </>}
    {error && <p role="alert">{error}</p>}
    <div className={s.actions}>
      <Button variant="secondary" onClick={onCancel} disabled={busy}>Cancel</Button>
      {change ? <Button variant="primary" onClick={() => void save()} disabled={busy}>
        {busy ? 'Verifying…' : current ? 'Confirm rename' : 'Confirm addition'}
      </Button> : <Button variant="primary" disabled={!name.trim() || !dataset.trim() || current?.name === name.trim()} onClick={review}>
        {current ? 'Review rename' : 'Review application'}
      </Button>}
    </div>
  </section>;
}

function ApplicationPreview({ app }: { app: Application }) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void verifySource(app, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])).then(() => {
      if (!controller.signal.aborted) setReady(true);
    }).catch(e => {
      if (!controller.signal.aborted) setError(e instanceof Error && e.name === 'Error' ? e.message :
        'Could not verify source access. Check Search and retry.');
    });
    return () => controller.abort();
  }, [app, retry]);

  return <section className={s.card} aria-label="Application preview">
    <div className={s.lead}>
      <div><h2>{app.name}</h2><p>{app.kind === 'view' ? 'Dataset View' : 'Dataset'} · <code>{app.dataset}</code></p></div>
      <CopyAppLink subject="application" path={applicationPath(app.id)} />
    </div>
    <p><strong>Preview only.</strong> Check recent spans and inspect a trace.
      Monitoring, maps, alerts and investigations are available for the installed application.</p>
    {error ? <><p role="alert">{error}</p><Button variant="secondary"
      onClick={() => { setError(''); setRetry(n => n + 1); }}>Retry access check</Button></>
      : ready ? <TelemetryPreview dataset={app.dataset} active={false} registered />
      : <p role="status">Checking source access…</p>}
  </section>;
}

function ApplicationDirectory({ binding, id }: { binding: Binding; id?: string }) {
  const navigate = useNavigate();
  const { registry, setRegistry, failed, refresh } = useApplicationRegistry();
  const [edit, setEdit] = useState<Edit>();
  const [notice, setNotice] = useState('');
  useEffect(() => { newQueryGeneration(); }, []);

  if (failed) return <div><p role="alert">Could not read the application registry. Check KV access and the saved registry format.</p>
    <Button variant="secondary" onClick={refresh}>Retry registry</Button></div>;
  if (!registry) return <p role="status">Loading applications…</p>;
  const apps = applicationList(registry, binding);
  const primary = apps[0];
  if (id) {
    const app = apps.find(item => item.id === id);
    if (!app) return <p role="alert">Application unavailable. Check the link or choose another application.</p>;
    if (app === primary) return <Navigate to="/" replace />;
    if (app.dataset === binding.dataset || app.dataset === binding.eventDataset) {
      return <p role="alert">The source now belongs to the installed application. Review Configuration before continuing.</p>;
    }
    return <ApplicationPreview app={app} />;
  }

  const columns = defineColumns<Application>([
    { id: 'name', label: 'Application', render: (name, app) => <Link to={applicationPath(app.id)}>{name}</Link> },
    { id: 'dataset', label: 'Source', render: (dataset, app) => <>{dataset}{app.kind === 'view' ? ' · View' : ''}</> },
    { id: 'kind', label: 'Mode', render: (_, app) => app.id === primary.id ? 'Installed' : 'Preview' },
    { id: 'id', label: 'Actions', render: (_, app) => <Button size="sm" variant="tertiary"
      aria-label={'Rename ' + app.name} onClick={() => setEdit({ current: app })}>Rename</Button> },
  ]);
  return <>
    <div className={s.lead}>
      <p>Choose an application for this tab. Switching leaves monitoring on <strong>{primary.name}</strong> running.</p>
      {!edit && <Button variant="primary" onClick={() => { setEdit({}); setNotice(''); }}>Add application</Button>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {edit ? <ApplicationForm registry={registry} binding={binding} current={edit.current}
      onCancel={() => setEdit(undefined)} onSaved={(next, name) => {
        setRegistry(next);
        setNotice(edit.current ? 'Renamed application to ' + name + '.' : 'Added ' + name + '. Select it to preview traces.');
        setEdit(undefined);
      }} /> : <>
      <div className={s.scroll}>
        <Table aria-label="Registered applications" columns={columns} items={apps}
          visibleColumns={columns.map(col => col.id)} appearance="flat" />
      </div>
      <p>Preview applications use on-demand searches. They do not run schedules or generate alerts.
        Application selection does not change access permissions.</p>
      <Button variant="secondary" onClick={() => navigate('/')}>Open installed application</Button>
    </>}
  </>;
}

export default function ApplicationsPage() {
  const { applicationId, '*': extra } = useParams();
  const dataset = useDataset();
  const eventDataset = useStore(eventDatasetStore);
  const loadError = useDatasetLoadError();
  const saved = useStore(hasSavedSource);
  // A legacy CLI installation can have existing searches without settings.
  const { inventory, problem } = useSetupInventory(!saved && !loadError && !extra, dataset, 0);
  return <>
    <div className={s.header}>
      <PageHeader breadcrumbs={<Breadcrumbs><Breadcrumb>Applications</Breadcrumb></Breadcrumbs>}
        actions={applicationId && <Link to={APPLICATIONS_PATH}>Switch application</Link>} />
    </div>
    <div className={s.grid}>
      {loadError || problem ? <p role="alert">Could not verify the installed application. Check Configuration and reload.</p>
        : extra ? <p role="alert">This application link is unavailable. Choose another application.</p>
        : !saved && !inventory ? <p role="status">Checking the installed application…</p>
        : inventory?.fresh ? <p>Connect your first application before adding another. <Link to={SETUP_PATH}>Open setup guide</Link></p>
        : <ApplicationDirectory key={JSON.stringify([dataset, eventDataset, applicationId])} id={applicationId}
          binding={{ dataset, eventDataset }} />}
    </div>
  </>;
}
