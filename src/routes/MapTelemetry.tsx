import { useState } from 'react';
import { Button, TextField, ToggleButtonGroup } from '@capra/core';
import { applicationList, validDataset, REGISTRY_KEY, type Registry, type Binding } from '../api/applications';
import { forSignal, roles, signals, suggest, type Mapping, type Profile, type Signal } from '../api/telemetryMapping';
import { rebind, type Recipe } from '../api/mappingRecipe';
import { askMapper } from '../api/mapperAgent';
import { discoverServices, inspectFields, previewMapping, type MappingPreview } from '../api/mappingPreview';
import {
  attachSignal, readSignals, publishView, reviewLink, signalKey, verifyPublication,
  type EditSource, type LinkReview, type Publication, type SignalLink,
} from '../api/mappedSignals';
import { directory, directoryQuery, observations } from '../api/mappedServices';
import { readViews } from '../api/mappedServiceReads';
import { runQuery } from '../api/cribl';
import { TelemetrySource } from './TelemetrySource';
import { SignalGroups } from './SignalResults';
import { labels, useMappingTask } from './useMappingTask';
import s from './ApplicationsPage.module.css';

type Props = {
  binding: Binding; registry: Registry; close: () => void;
  destination?: { id: string; name: string; service?: string };
  revision?: EditSource & { recipe?: Recipe };
  saved: (app: LinkReview['app'], link: SignalLink) => void;
};

function MappingFields({ profile, plan, update }: {
  profile: Profile; plan: Mapping; update: (patch: Partial<Mapping>) => void;
}) {
  const fields = profile.fields.map((f, i) => <option key={i} value={i}>
    {f.path.map(k => k.includes('.') ? '[' + k + ']' : k).join('.')} · {f.type} · {f.count}/{profile.rows}
  </option>);
  const optional = (label: string, key: 'hostId' | 'hostName' | 'duration' | 'rate') =>
    <label>{label}<select value={plan[key] ?? ''} onChange={e =>
      update({ [key]: e.target.value ? Number(e.target.value) : undefined,
        ...(key === 'duration' ? {durationUnit:undefined} : key === 'rate' ? {rateUnit:undefined} : {}) })}>
      <option value="">Skip field</option>{fields}</select></label>;
  return <>
    <div className={s.fields}>
      <label>Limit to field<select value={plan.filter ?? ''} onChange={e => update({
        filter: e.target.value ? Number(e.target.value) : undefined, equals: '', fixedService: '',
      })}><option value="">All events</option>{fields}</select></label>
      {plan.filter !== undefined && <>
        <TextField label="Equals exactly" value={plan.equals} maxLength={128} onChange={equals => update({ equals })} />
        <TextField label="Assign one service (optional)" value={plan.fixedService} maxLength={100}
          onChange={fixedService => update({ fixedService })} />
      </>}
    </div>
    <div className={s.fields}>
      {forSignal[plan.type].map(role => role === 'service' && plan.fixedService.trim() ? null :
        <label key={role}>{roles[role]}{role === 'parent' && ' (optional)'}
          <select value={plan.fields[role] ?? ''} onChange={e => update({ fields: {
            ...plan.fields, [role]: e.target.value ? Number(e.target.value) : undefined,
          } })}><option value="">Choose a field</option>{fields}</select>
        </label>)}
      {plan.type === 'logs' && <label>Severity format<select value={plan.severity}
        onChange={e => update({ severity: e.target.value as Mapping['severity'] })}>
        <option value="text">Level names</option><option value="syslog">Syslog codes 0–7</option>
        <option value="otel">OpenTelemetry numbers 1–24</option></select></label>}
      {plan.type === 'metrics' && <>
        <label>Metric type<select value={plan.metricType} onChange={e => update({ metricType: e.target.value as Mapping['metricType'] })}>
          <option value="gauge">Gauge</option><option value="counter">Cumulative counter</option></select></label>
        <TextField label="Multiply values by" value={plan.scale} onChange={scale => update({ scale })} />
        <TextField label="Output unit" placeholder="ms, By or 1" value={plan.unit} maxLength={30} onChange={unit => update({ unit })} />
      </>}
    </div>
    <div>
      <h2>Optional service context</h2>
      <p>Review detected fields before sharing them. Use a stable machine ID for host metrics.
        A hostname alone is a display label.</p>
    </div>
    <div className={s.fields}>
      {optional('Host ID', 'hostId')}{optional('Host name', 'hostName')}
      {plan.type === 'logs' && <>
        {optional('Recorded duration', 'duration')}
        {plan.duration !== undefined && <label>Duration unit<select value={plan.durationUnit ?? ''}
          onChange={e => update({durationUnit: e.target.value as Mapping['durationUnit']})}>
          <option value="">Choose unit</option>{['s','ms','us','ns'].map(u => <option key={u}>{u}</option>)}
        </select></label>}
        {optional('Reported rate', 'rate')}
        {plan.rate !== undefined && <label>Rate unit<select value={plan.rateUnit ?? ''}
          onChange={e => update({rateUnit: e.target.value as Mapping['rateUnit']})}>
          <option value="">Choose unit</option><option value="s">Per second</option><option value="min">Per minute</option>
        </select></label>}
      </>}
    </div>
    {plan.type === 'logs' && <p>Only choose a measured duration or rate with consistent units.
      Skip counters and totals. Missing readings stay unmeasured.</p>}
  </>;
}

function Summary({ preview }: { preview: MappingPreview }) {
  const { total, scoped, measured: { full, half }, type, groups } = preview;
  return <>
    <div className={s.stats}>
      {[[total, 'Input'], [total - scoped, 'Outside filter'], [scoped - full.mapped, 'Missing or invalid'],
        [full.mapped, 'Mapped'], [half.mapped, 'Mapped in second half']].map(([value, label]) =>
        <div key={label}><strong>{value.toLocaleString()}</strong>{label}</div>)}
    </div>
    <p>Both time checks passed. Review the top 20 groups. Verify that the names identify the intended services.
      A matching name alone cannot establish identity.</p>
    <SignalGroups rows={groups} type={type} />
    <details><summary>View definition</summary><pre tabIndex={0}>{preview.query}</pre></details>
  </>;
}

const makeId = (type: Signal) => 'apm_' + type + '_' + crypto.randomUUID().slice(0, 12).replace('-', '');

export default function MapTelemetry({ binding, registry, saved, close, destination, revision }: Props) {
  const source = revision?.before[revision.index];
  const old = source && source.active !== null ? source.revisions[source.active] : undefined;
  const [dataset, setDataset] = useState(revision?.recipe?.dataset ?? '');
  const [minutes, setMinutes] = useState(10);
  const [type, setType] = useState<Signal>(old?.type ?? 'logs');
  const [sample, setSample] = useState<Awaited<ReturnType<typeof inspectFields>>>();
  const [plan, setPlan] = useState<Mapping>();
  const [hint, setHint] = useState('');
  const [preview, setPreview] = useState<MappingPreview>();
  const [view, setView] = useState('');
  const [sent, setSent] = useState<Publication>();
  const [link, setLink] = useState<SignalLink>();
  const [target, setTarget] = useState(destination?.id ?? '');
  const [names, setNames] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [review, setReview] = useState<LinkReview>();
  const { run, busy, status, clear } = useMappingTask();
  const step = link ? 4 : preview ? 3 : plan ? 2 : 1;
  const id = dataset.trim();
  const apps = applicationList(registry, binding);
  function back() {
    clear();
    if (review) setReview(undefined);
    else if (preview) { setPreview(undefined); setSent(undefined); setView(makeId(type)); }
    else { setSample(undefined); setPlan(undefined); setHint(''); setNames([]); }
  }
  function publish() {
    if (!preview) return;
    void run('Verifying the saved view across both intervals', async signal => {
      if (sent) return setLink(await verifyPublication(sent, signal));
      const publication = { preview, view, description: 'APM ' + type + ' mapping ' + crypto.randomUUID() };
      setSent(publication);
      setLink(await publishView(publication, signal));
    });
  }

  return <section className={s.mapper} aria-label="Map telemetry">
    <div className={s.lead}><h2>{old ? 'Edit '+old.view : 'Map telemetry'}</h2><Button variant="tertiary" onClick={close} disabled={busy}>Close</Button></div>
    <ol className={s.steps}>{['Source', 'Fields', 'Review view', 'Link to APM'].map((title, i) =>
      <li key={title} aria-current={step === i + 1 ? 'step' : undefined}>{i + 1} · {title}</li>)}</ol>
    {sample && <p><strong>{labels[type]} · {id}</strong> · {new Date(sample.range.start * 1000).toLocaleString()}
      {' – '}{new Date(sample.range.end * 1000).toLocaleTimeString()} (local)</p>}
    <fieldset className={s.controls} disabled={busy}>
      {!plan && <>
        {old && <p>Publish a new {labels[type]} revision for <strong>{destination?.name}</strong>. The current view remains active until you confirm the switch. {revision?.recipe && 'Inspect fields to reopen your saved selections.'}</p>}
        {!old && destination && <p>Adding telemetry to <strong>{destination.name}</strong>{destination.service && <> for <strong>{destination.service}</strong></>}.
          Select any available signal. Each service can have logs, metrics and traces.</p>}
        <p>Project existing Search events into a new Dataset View. Your original dataset, monitoring and history stay in place.</p>
        <ToggleButtonGroup aria-label="Signal" selectionMode="single" disallowEmptySelection disabled={busy || !!old}
          selectedKeys={new Set([type])} onSelectionChange={keys => setType([...keys][0] as Signal)}
          items={signals.map(key => ({ key, text: labels[key] }))} />
        <TelemetrySource draft={dataset} onChange={setDataset} saving={busy} eventDataset={binding.eventDataset} />
        <p>Use an eligible Lakehouse Engine or federated v2 dataset. Search checks support when creating the view.
          Native Metrics Datasets and other views cannot be sources.</p>
        <label>Sample interval<select value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
          {[10, 30, 60].map(n => <option key={n} value={n}>{n} minutes ending 4 minutes ago</option>)}
        </select></label>
        <p>Search returns up to 200 events to this browser. APM keeps only the field inventory in memory.</p>
        <div className={s.actions}><Button variant="primary" disabled={busy || !validDataset(id, 'dataset') || id === binding.eventDataset}
          onClick={() => void run('Profiling fields', async signal => {
            const result = await inspectFields(id, minutes, signal);
            const restore = revision?.recipe && revision.recipe.dataset === id;
            setPlan(restore && revision.recipe ? rebind(revision.recipe,result.profile) : suggest(result.profile,type));
            setSample(result); setHint(restore ? 'Saved selections restored. Review them against the new sample.' : ''); setView(makeId(type));
          })}>Inspect fields</Button></div>
      </>}
      {sample && plan && !preview && <>
        <p>Review suggested fields for {sample.profile.rows} events. Keep secrets out of filters and service names.
          To assign a fixed service, limit the view to an exact field value.</p>
        {sample.profile.clipped && <p role="status">Showing the first 120 eligible fields. Narrow the source if a field is missing.</p>}
        <details><summary>Optional ARE suggestions · {sample.profile.fields.length} fields</summary>
          <p>Send only the following names, types and counts to a retained agent session. Review names for sensitive information.
            Suggestions replace field selections. No event values or filter text are sent.</p>
          <pre tabIndex={0}>{sample.profile.fields.map(f => JSON.stringify(f.path) + ' · ' + f.type + ' · ' + f.count).join('\n')}</pre>
          <Button variant="secondary" disabled={busy} onClick={() => void run('Asking ARE', async signal => {
            const fields = await askMapper(sample.profile, type, signal);
            setPlan({ ...plan, fields }); setHint('Review the ' + Object.keys(fields).length + ' ARE suggestions and complete any missing fields.');
          })}>Ask ARE to suggest fields</Button>
        </details>
        {hint && <p role="status">{hint}</p>}
        <MappingFields plan={plan} profile={sample.profile} update={patch => { clear(); setPlan({ ...plan, ...patch }); }} />
        {destination?.service && <p>Map the service identity field directly if it already uses <strong>{destination.service}</strong>.
          Otherwise limit the view to this service’s exact source value, then assign it here.
          {plan.filter !== undefined && <Button variant="secondary" onClick={() => setPlan({ ...plan, fixedService: destination.service! })}>
            {'Assign to '+destination.service}</Button>}</p>}
        {plan.filter !== undefined && <details>
          <summary>Assign this filter to a service from an existing application</summary>
          <p>Find up to 100 service names on spans or linked views in the sample interval. Choose a name only if it uniquely identifies the service.</p>
          <div className={s.fields}>
            <label>Application to search<select disabled={!!destination} value={target} onChange={e => {
              setTarget(e.target.value); setNames([]); setPlan({ ...plan, fixedService: '' });
            }}>
              <option value="">Choose an application</option>
              {apps.map(a => <option value={a.id} key={a.id}>{a.name} · {a.dataset}</option>)}
            </select></label>
            <div className={s.actions}><Button variant="secondary" disabled={busy || !target}
              onClick={() => void run('Finding service names', async signal => {
                const app = apps.find(a => a.id === target);
                if (!app) return;
                if (app.kind === 'dataset') return setNames(await discoverServices(app, sample.range, signal));
                const links = await readSignals(app, signal);
                if (!links.length) throw Error('No mapped views in this application. Enter a service name manually.');
                const results = await readViews(links,signal,async link => ({
                  rows: observations(link, await runQuery(directoryQuery(link), String(sample.range.start),
                    String(sample.range.end), 100, signal))
                }));
                const candidates = directory(results).map(r => r.service).slice(0,100);
                if (!candidates.length) throw Error('No names in the available views. Enter a service name manually.');
                setNames(candidates);
              })}>Find services</Button></div>
          </div>
          {names.length > 0 && <label>Observed service<select value={plan.fixedService}
            onChange={e => setPlan({ ...plan, fixedService: e.target.value })}>
            <option value="">Use a field instead</option>
            {names.map(v => <option key={v} value={v}>{v}</option>)}
          </select></label>}
        </details>}
        <p>{type === 'metrics' ? 'Use one type, multiplier and unit per view. Filter mixed streams first. Values are samples only.'
          : type === 'logs' ? 'Rows without a service, message or recognized severity are excluded. The view exposes the selected message.'
          : 'Use real trace and span IDs and epoch nanoseconds. No inferred parent relationships.'}</p>
        <div className={s.actions}><Button variant="secondary" onClick={back} disabled={busy}>Change source</Button>
          <Button variant="primary" disabled={busy} onClick={() => void run('Checking coverage and service groups',
            async signal => setPreview(await previewMapping(id, sample, plan, signal)))}>Preview mapping</Button></div>
      </>}
      {preview && !link && <>
        <Summary preview={preview} />
        {!sent && <TextField label="New Dataset View ID" value={view} onChange={setView} maxLength={128} disabled={busy} />}
        {!sent && !validDataset(view, 'view') && <p role="alert">Use letters, digits and underscores. Avoid reserved IDs and the _view suffix.</p>}
        <p>{sent ? <>Check <strong>{sent.view}</strong> in Search before starting another revision. Checking again only reads this view.</>
          : <>Create a private Dataset View <strong>{view}</strong> on <strong>{id}</strong> for all time?
            This persists the reviewed projection and any filter values. Sharing and APM linking are separate.</>}</p>
        <div className={s.actions}><Button variant="secondary" onClick={back} disabled={busy}>Edit mapping</Button>
          <Button variant="primary" disabled={busy || !validDataset(view, 'view') || view === binding.eventDataset || view === id}
            onClick={publish}>{sent ? 'Check again' : 'Create private view'}</Button></div>
      </>}
      {link && <>
        <p role="status">Verified <strong>{link.view}</strong> against the preview in both intervals. The view remains in Search if you close now.</p>
        {!review ? <>
          <label>Destination<select disabled={!!destination} value={target} onChange={e => setTarget(e.target.value)}>
            <option value="">New preview application</option>
            {apps.map(app => <option key={app.id} value={app.id}>{app.name} · {app.dataset}</option>)}
          </select></label>
          {!target && <TextField label="New application name" value={name} onChange={setName} maxLength={80} disabled={busy} />}
          <div className={s.actions}><Button variant="primary" disabled={busy || (!target && !name.trim())}
            onClick={() => void run('Checking application links', async signal => setReview(await reviewLink(registry, binding, target, name, link, signal, revision)))}>
            Review link</Button></div>
        </> : <>
          {destination?.service && <p>Check that the new view reports the exact service name <strong>{destination.service}</strong>.
            Different names appear as separate services.</p>}
          <p>{old ? <>Replace <strong>{old.view}</strong> with </> : 'Link '}<strong>{link.view}</strong> {old?'for':'to'} <strong>{review.app.name}</strong> in <code>{signalKey(review.app)}</code>
            {review.change && <> and add a preview to <code>{REGISTRY_KEY}</code></>} for everyone using APM?
            Only confirm if the mapped names uniquely identify services in this application. Equal names across linked views
            will appear on the same service page. Use a scope filter for overlapping environments or namespaces.
            Members need access to the view definition in Search. This enables on-demand reads only. {old?'Old links to this revision will stop opening. You can restore it from Data sources.':'Existing links stay in place.'} History and alerts stay in place.</p>
          <div className={s.actions}><Button variant="secondary" onClick={back} disabled={busy}>{destination?'Back':'Change destination'}</Button>
            <Button variant="primary" disabled={busy} onClick={() => void run('Saving link',
              async signal => {
                await attachSignal(review, signal);
                saved(review.app, review.link);
              })}>{old?'Confirm replacement':'Confirm link'}</Button></div>
        </>}
      </>}
    </fieldset>
    {status}
  </section>;
}
