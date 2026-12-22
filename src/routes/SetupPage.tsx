import { activeId } from '../api/applicationScope';
import { useCallback, useEffect, useState } from 'react';
import { Breadcrumb, Breadcrumbs, Button, PageHeader, Step, Stepper } from '@capra/core';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useStore } from '@criblio/app-utils/store';
import { useDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import { hasSavedSource, settingsReady } from '../api/appSettings';
import { eventDatasetStore } from '../api/eventDataset';
import { validSource } from '../api/setupPreview';
import MetricsBackfillPanel from '../components/MetricsBackfillPanel';
import { CONFIGURATION_PATH } from './paths';
import { useSetupInventory } from './useSetupInventory';
import { ConnectTelemetry, TelemetrySource } from './TelemetrySource';
import TelemetryPreview from './TelemetryPreview';
import EventStorage from './EventStorage';
import StartOver from './StartOver';
import { SetupPlan } from './SetupPlan';
import { OptionalSchedules } from './OptionalSchedules';
import InstallSchedules from './InstallSchedules';
import s from './SetupPage.module.css';

const steps = ['Telemetry', 'Event storage', 'Searches', 'Metrics'];
const headings = ['dataset-heading', 'event-heading', 'workload-heading', 'metrics-heading', 'finish-heading'];

function SetupProgress({ step, skipped }: { step: number; skipped: boolean }) {
  return <>
    <div className={s.steps}>
      <Stepper aria-label="Setup progress">
        {steps.map((label, i) => <Step key={label} title={label}
          subtitle={i === 3 ? (skipped ? 'Skipped' : 'Optional') : undefined}
          variant={step === i ? 'current' : step > i ? 'complete' : 'waiting'} />)}
      </Stepper>
    </div>
    <div className={s.compact}>
      {step === 4 ? 'Setup complete' : 'Step ' + (step + 1) + ' of 4 · ' + steps[step] + (step === 3 ? ' (optional)' : '')}
      <progress aria-label="Setup progress" value={Math.min(4, step + 1)} max={4} />
    </div>
  </>;
}

// Derive progress from the verified installation. Reloading a step must never
// replay a write or interpret an unavailable inventory as an empty workspace.
export default function SetupPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const current = useDataset();
  const events = useStore(eventDatasetStore);
  const saved = useStore(hasSavedSource);
  const loadError = useDatasetLoadError();
  const ready = useStore(settingsReady) && !loadError;
  const [draft, setDraft] = useState(() => typeof location.state?.source === 'string' && !saved
    ? location.state.source as string : current);
  const source = draft.trim();
  const valid = validSource(source);
  const [storage, setStorage] = useState(false);
  const [reviewStorage, setReviewStorage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [failures, setFailures] = useState<string[]>();
  const [uncertain, setUncertain] = useState(false);
  const [backfill, setBackfill] = useState<'skipped' | 'reviewed'>();
  const scope = JSON.stringify([current, events, retry]);
  const { inventory, problem, conflict } = useSetupInventory(ready, scope, 0);
  const [verified, setVerified] = useState<string>();
  const verify = useCallback(() => setVerified(scope), [scope]);

  const needsReview = conflict || (inventory && !inventory.fresh && !inventory.provisioned);
  const change = saved && source !== current;
  const checking = !inventory && !problem;
  const verifying = checking && (saved || storage || !!events);
  const step = needsReview || !ready || problem || checking ? 0
    : inventory?.provisioned ? (backfill || !inventory.volume.metrics ? 4 : 3)
    : events ? (verified === scope && !reviewStorage ? 2 : 1)
    : storage ? 1 : 0;
  const exit = () => navigate(CONFIGURATION_PATH);
  const nextCheck = () => setRetry(n => n + 1);

  useEffect(() => {
    if (checking || needsReview || problem || (step === 0 && document.activeElement?.closest('#dataset'))) return;
    document.getElementById(headings[step])?.focus();
  }, [step, checking, needsReview, problem]);

  return <div className={s.page}>
    <header className={s.top}>
      <PageHeader breadcrumbs={<Breadcrumbs><Breadcrumb>Guided setup</Breadcrumb></Breadcrumbs>} />
      <Button variant="secondary" size="sm" disabled={busy} onClick={exit}>Exit to Configuration</Button>
    </header>
    <div className={s.grid}>
      <div className={s.guide}>
        <h1>Set up Cribl APM</h1>
        <p className={s.intro}>Connect OpenTelemetry data, then choose how APM collects signals for your dashboards and alerts.</p>
        {!verifying && !loadError && !needsReview && <SetupProgress step={step}
          skipped={backfill === 'skipped' || inventory?.volume.metrics === 0} />}
        <div className={s.panel}>
          {loadError ? <p role="alert">Could not load the shared settings. Check app permissions and reload before continuing.</p>
            : verifying ? <p role="status">Verifying setup for {current}…</p>
            : needsReview ? <>
              <h2>Review your existing installation</h2>
              <p role="alert">{conflict ? 'The installed searches and saved settings use different datasets.'
                : 'Setup is incomplete. Review the remaining changes in Configuration.'}
                {!!failures?.length && <> Unconfirmed searches · {failures.join(', ')}</>}</p>
              <Button variant="primary" onClick={exit}>Review configuration</Button>
            </> : <>
              {step === 0 && <section id="dataset" aria-labelledby="dataset-heading">
                <h2 id="dataset-heading" tabIndex={-1}>{activeId ? 'Check your telemetry' : 'Choose your telemetry dataset'}</h2>
                {!activeId && <p>Choose the dataset receiving your OpenTelemetry spans in OTLP format.
                  A Lakehouse Engine gives you faster queries. Cribl Lake also works.</p>}
                {activeId ? <p>Registered telemetry dataset · <strong>{current}</strong></p>
                  : <TelemetrySource draft={draft} onChange={setDraft} saving={busy} />}
                <ConnectTelemetry />
                <TelemetryPreview key={source} dataset={valid ? source : ''} active={false} />
                {problem && <div role="alert"><p>{problem}</p>
                  <Button variant="secondary" onClick={nextCheck}>Retry setup check</Button>
                </div>}
                {checking && <p role="status">Checking existing searches…</p>}
                {inventory?.fresh && (change ? valid && <StartOver key={source} previous={{ dataset: current }}
                  installed={current} selected={source} saving={busy} onSaving={setBusy}
                  onComplete={nextCheck} onCancel={() => setDraft(current)} /> :
                  <div className={s.footer}>
                    <Button variant="primary" disabled={!valid || busy} onClick={() => setStorage(true)}>Continue to event storage</Button>
                  </div>)}
              </section>}
              {inventory?.fresh && (storage || events) && <EventStorage key={scope} hidden={step !== 1}
                telemetry={events ? current : source} current={current} configured={events} fresh
                saving={busy} onSaving={setBusy} onVerified={verify} />}
              {step === 1 && <div className={s.footer}>
                {events ? <>
                  <Button variant="secondary" disabled={busy} onClick={exit}>Change source in Configuration</Button>
                  {verified === scope && <Button variant="primary" onClick={() => setReviewStorage(false)}>Continue to searches</Button>}
                </> : <Button variant="secondary" disabled={busy} onClick={() => setStorage(false)}>Previous</Button>}
              </div>}
              {step === 2 && inventory && events && <>
                <section aria-labelledby="workload-heading">
                  <h2 id="workload-heading" tabIndex={-1}>Review the workload</h2>
                  <p>Read spans from <strong>{current}</strong> and store APM events in <strong>{events}</strong>.</p>
                  <SetupPlan volume={inventory.volume} owners={inventory.owners} />
                  <OptionalSchedules installed={inventory.installed} saving={busy} onSaving={setBusy}
                    onFailure={() => setUncertain(true)} onSaved={nextCheck} />
                </section>
                <section id="provisioning" className={s.provision}>
                  {failures && <p role="alert">Could not verify creation. Check Search permissions before retrying.</p>}
                  {uncertain ? <p role="alert">Reload to verify your schedule choices before continuing.</p>
                    : <InstallSchedules source={current} events={events} plan={inventory.plan} busy={busy}
                      onBusy={setBusy} onFinish={failed => { setFailures(failed); nextCheck(); }} />}
                  <Button variant="secondary" disabled={busy} onClick={() => setReviewStorage(true)}>Previous</Button>
                </section>
              </>}
              {step === 3 && inventory?.provisioned && <section id="metrics-backfill" aria-labelledby="metrics-heading">
                <h2 id="metrics-heading" tabIndex={-1}>Metrics backfill</h2>
                <p>APM verified {inventory.plan.length} searches. They collect new data automatically.
                  Fill in earlier dashboard history now or run this later from Configuration.</p>
                <MetricsBackfillPanel onFinish={setBackfill} onBusy={setBusy} onReview={exit} />
              </section>}
              {step === 4 && inventory?.provisioned && <section aria-labelledby="finish-heading">
                <h2 id="finish-heading" tabIndex={-1}>Setup complete</h2>
                <p>APM verified {inventory.plan.length} saved searches for <strong>{current}</strong>.
                  Alerts, incidents and deployments will be stored in <strong>{events ?? current}</strong>.</p>
                {backfill === 'skipped' && <p>Backfill skipped. New metrics will arrive as scheduled searches run.</p>}
                <p>Explore traces now. After two scheduled runs, check exports in Configuration under Scheduled results.</p>
                <div className={s.footer}>
                  <Link to="/services">View services</Link>
                  <Link className={s.action} to="/traces">Find traces</Link>
                </div>
              </section>}
            </>}
        </div>
      </div>
    </div>
  </div>;
}
