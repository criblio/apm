import { useCallback, useEffect, useState } from 'react';
import { Breadcrumb, Breadcrumbs, Button, PageHeader, Step, Stepper, Switch } from '@capra/core';
import { useStore } from '@criblio/app-utils/store';
import StatusBanner from '../components/StatusBanner';
import ProvisioningPanel from '@criblio/app-utils/provisioning-panel';
import {
  panelConfig, createBrowserHttpClient, planOnly, verifySavedSearches,
} from '../api/provisioner';
import { inspectEventStorage } from '../api/eventStorage';
import EventStorage from './EventStorage';
import EventRecovery from './EventRecovery';
import InstallSchedules from './InstallSchedules';
import { eventDatasetStore } from '../api/eventDataset';
import DatasetProvisioningPanel from '../components/DatasetProvisioningPanel';
import MetricsBackfillPanel from '../components/MetricsBackfillPanel';
import LifecycleStatus from './LifecycleStatus';
import { useSetupInventory } from './useSetupInventory';
import { Link } from 'react-router-dom';
import { validSource } from '../api/setupPreview';
import { ConnectTelemetry, TelemetrySource } from './TelemetrySource';
import TelemetryPreview from './TelemetryPreview';
import { OptionalSchedules } from './OptionalSchedules';
import { RecentRuns, SetupPlan } from './SetupPlan';
import SearchOwnership from './SearchOwnership';
import SettingsNav, { type NavGroup } from './SettingsNav';
import { areInvestigations, loadAppSettings, saveAppSettings, settingsReady, SETTINGS_KEY } from '../api/appSettings';
import { setCurrentDataset, useDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import { setStreamFilterEnabled } from '../api/streamFilter';
import { setLowVolumeMode } from '../api/lowVolumeMode';
import { setSearchCadence, CADENCE_OPTIONS, type CadenceOption } from '@criblio/app-utils/cadence';
import { DEFAULT_FILTER_RULES } from '../api/errorFilter';
import { listTraceOriginators, type TraceOriginatorRow } from '../api/search';
import { useStreamFilterEnabled } from '../hooks/useStreamFilter';
import { useLowVolumeMode } from '../hooks/useLowVolumeMode';
import { useSearchCadence } from '../hooks/useSearchCadence';
import s from './SettingsPage.module.css';

function InvestigationSetup() {
  const enabled = useStore(areInvestigations);
  const readError = useDatasetLoadError();
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState(false);

  async function save() {
    if (saving || enabled === null || readError || !confirm) return;
    setSaving(true);
    setFailed(false);
    try {
      await saveAppSettings({ areInvestigations: !enabled });
      areInvestigations.set(!enabled);
      setSaved(true);
      setConfirm(false);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section id="server-investigations" aria-labelledby="server-heading" className={s.card}>
      <div className={s.investigationHeader}>
        <h2 id="server-heading" className={s.sectionTitle}>Server-side investigations</h2>
        <Switch aria-labelledby="server-heading" checked={!!enabled}
          disabled={enabled === null || !!readError || saving || confirm}
          onChange={() => { setConfirm(true); setSaved(false); setFailed(false); }} />
      </div>
      <p className={s.sectionHelp}>
        Open Investigate in Server mode for everyone using this installation. Cribl retains each
        session. The agent can read metrics and APM automatically approves up to six bounded KQL jobs on the configured dataset.
        The metrics permission also allows general inline and saved queries. You can still switch to Copilot.
        Alerts never start an investigation automatically.
      </p>
      {readError ? <StatusBanner kind="error">Reload APM to read this setting before changing it.</StatusBanner>
        : enabled === null ? <span role="status">Loading settings…</span>
        : confirm ? <>
          <p>Update <code>{SETTINGS_KEY}</code> for this installation? {enabled
            ? 'This hides the session history. Existing sessions stay on the server.'
            : 'Each investigation uses model quota and can run Search jobs without asking again.'}</p>
          <div className={s.investigationActions}>
            <Button variant="secondary" disabled={saving} onClick={() => { setConfirm(false); setFailed(false); }}>Cancel</Button>
            <Button variant="primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : enabled ? 'Disable server investigations' : 'Enable server investigations'}</Button>
          </div>
        </> : saved && <span role="status">Saved. Server-side investigations are {enabled ? 'on' : 'off'}.</span>}
      {failed && <StatusBanner kind="error">Could not confirm the change. Check app permissions and reload before trying again.</StatusBanner>}
    </section>
  );
}

export default function SettingsPage() {
  const currentDataset = useDataset();
  const settingsLoadError = useDatasetLoadError();
  const ready = useStore(settingsReady) && !settingsLoadError;
  const currentStreamFilter = useStreamFilterEnabled();
  const currentLowVolume = useLowVolumeMode();
  const currentCadence = useSearchCadence();
  const [draft, setDraft] = useState<string>(currentDataset);
  const [revision, setRevision] = useState(0);
  const [retry, setRetry] = useState(0);
  const [scheduleUncertain, setScheduleUncertain] = useState(false);
  const [showStorage, setShowStorage] = useState(false);
  const [allSettings, setAllSettings] = useState(false);
  const [installFailures, setInstallFailures] = useState<string[]>();
  const configuredEvents = useStore(eventDatasetStore);
  const [verifiedEvents, setVerifiedEvents] = useState<string>();
  const scope = JSON.stringify([currentDataset, configuredEvents, retry, currentCadence, currentLowVolume, currentStreamFilter]);
  const planKey = JSON.stringify([scope, revision]);
  const { inventory, problem, conflict } = useSetupInventory(ready, scope, revision);
  const { legacyAlert = null, backendAlerts = false, keepSeries = false, fresh = false } = inventory ?? {};
  const storageVerified = useCallback(() => setVerifiedEvents(scope), [scope]);
  const storageReady = !!inventory && (configuredEvents ? verifiedEvents === scope : !fresh);
  const scheduled = storageReady && inventory?.provisioned === true;
  const installed = !!inventory && !fresh;
  const incompatibleCadence = backendAlerts && currentCadence !== '5m' && currentCadence !== '10m';
  const [saving, setSaving] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [streamFilterSaving, setStreamFilterSaving] = useState(false);
  const [lowVolumeSaving, setLowVolumeSaving] = useState(false);
  const [cadenceSaving, setCadenceSaving] = useState(false);
  const [disabledRules, setDisabledRules] = useState<Record<string, boolean>>({});
  const [rulesSaving, setRulesSaving] = useState(false);
  const [originators, setOriginators] = useState<TraceOriginatorRow[]>([]);
  const [originatorState, setOriginatorState] = useState<'idle' | 'loading' | 'done' | 'failed'>('idle');
  const [originatorsOpen, setOriginatorsOpen] = useState(false);

  // Keep the originator query off the setup path until requested.
  useEffect(() => {
    loadAppSettings().then((s) => {
      if (s?.disabledFilterRules) {
        setDisabledRules(s.disabledFilterRules);
      }
      if (s?.lowVolumeMode === true) {
        setLowVolumeMode(true);
      }
    }).catch(() => {});
  }, []);

  const handleRuleToggle = useCallback(async (ruleId: string, disabled: boolean) => {
    const next = { ...disabledRules, [ruleId]: disabled };
    // Drop falsy entries so the stored map stays minimal.
    if (!disabled) delete next[ruleId];
    setDisabledRules(next);
    setRulesSaving(true);
    try {
      await saveAppSettings({ disabledFilterRules: next });
      setFlash(`Filter rule ${disabled ? 'disabled' : 'enabled'}. Reload Home to see the change; alerts/metrics need a redeploy.`);
      setTimeout(() => setFlash(null), 6000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRulesSaving(false);
    }
  }, [disabledRules]);

  // Sync draft when the current dataset updates externally (e.g. first
  // KV load finishes after page mount).
  useEffect(() => {
    setDraft(currentDataset);
  }, [currentDataset]);

  const trimmed = draft.trim();
  const dirty = trimmed !== currentDataset;
  const valid = validSource(trimmed);

  async function handleSave() {
    if (!ready || !inventory || !valid || saving) return;
    setSaving(true);
    setError(null);
    setFlash(null);
    try {
      // Keep an existing writer on its original destination when changing
      // telemetry. A fresh setup chooses its event dataset separately.
      const pin = !fresh && !configuredEvents ? currentDataset : undefined;
      const http = createBrowserHttpClient();
      const latest = await loadAppSettings();
      if ((latest.dataset ?? 'otel') !== currentDataset || latest.eventDataset !== configuredEvents ||
          ((await planOnly(http)).current.length === 0) !== fresh) {
        throw Error('Storage settings or installed searches changed. Reload before saving.');
      }
      if (pin || configuredEvents) await inspectEventStorage(http, trimmed, pin ?? configuredEvents);
      await saveAppSettings({ dataset: trimmed, ...(pin && { eventDataset: pin }) });
      if (pin) eventDatasetStore.set(pin);
      // Switching datasets remounts this page and invalidates the preview.
      setCurrentDataset(trimmed);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  function handleReset() {
    setDraft(currentDataset);
    setError(null);
    setFlash(null);
  }

  async function handleLowVolumeToggle(next: boolean) {
    if (lowVolumeSaving) return;
    setLowVolumeSaving(true);
    setError(null);
    try {
      setLowVolumeMode(next);
      await saveAppSettings({ lowVolumeMode: next });
      setFlash(`Low-volume mode ${next ? 'on' : 'off'}. Review Provisioning to apply the new alert thresholds.`);
      setTimeout(() => setFlash(null), 6000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setLowVolumeMode(!next);
    } finally {
      setLowVolumeSaving(false);
    }
  }

  async function handleStreamFilterToggle(next: boolean) {
    if (streamFilterSaving) return;
    setStreamFilterSaving(true);
    setError(null);
    try {
      // Apply locally first so the page re-fetches immediately; persist
      // in the background. If the PUT fails, roll back the in-memory
      // state to match what was last loaded.
      setStreamFilterEnabled(next);
      await saveAppSettings({ filterLongPollTraces: next });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStreamFilterEnabled(!next);
    } finally {
      setStreamFilterSaving(false);
    }
  }

  async function handleCadenceChange(next: CadenceOption) {
    if (cadenceSaving || next === currentCadence) return;
    setCadenceSaving(true);
    setError(null);
    try {
      setSearchCadence(next);
      await saveAppSettings({ searchCadence: next });
      setFlash(`Detection cadence set to ${next}. Review Provisioning to apply.`);
      setTimeout(() => setFlash(null), 6000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSearchCadence(currentCadence);
    } finally {
      setCadenceSaving(false);
    }
  }

  const cadenceInfo = CADENCE_OPTIONS.find((o) => o.value === currentCadence);

  const firstRun = ready && legacyAlert === false && fresh && !configuredEvents;
  const finished = scheduled && !!installFailures;
  const guided = (fresh || finished) && !allSettings;
  const storageVisible = !!inventory && (!firstRun || showStorage);
  const scheduleVisible = storageReady || legacyAlert === true;
  const canCheckRuns = installed && storageReady && !legacyAlert;
  const reviewStep = fresh && storageReady;

  useEffect(() => {
    if (showStorage && firstRun) document.getElementById('event-heading')?.focus();
  }, [showStorage, firstRun]);

  useEffect(() => {
    if (finished) document.getElementById('finish-heading')?.focus();
    else if (reviewStep) document.getElementById('workload-heading')?.focus();
  }, [reviewStep, finished]);

  const preview = ready && <TelemetryPreview key={trimmed} dataset={valid ? trimmed : ''} active={!dirty} />;
  const navGroups: readonly NavGroup[] = [
    {
      title: 'Setup',
      items: [
        { id: 'dataset', label: 'Telemetry dataset' },
        ...(storageVisible ? [{ id: 'event-storage', label: 'APM event storage' }] : []),
        ...(scheduleVisible ? [{ id: 'provisioning', label: 'Scheduled searches' }] : []),
      ],
    },
    {
      title: 'Workspace',
      items: [
        { id: 'server-investigations', label: 'Server-side investigations' },
        { id: 'cadence', label: 'Detection cadence' },
        { id: 'low-volume', label: 'Low-volume mode' },
      ],
    },
    {
      title: 'Filtering & heuristics',
      items: [
        { id: 'noise-filters', label: 'Noise filters' },
        { id: 'error-filtering', label: 'Error filtering' },
      ],
    },
    {
      title: 'Diagnostics',
      items: [
        ...(ready ? [{ id: 'setup-status', label: 'Backend check' }] : []),
        ...(canCheckRuns ? [{ id: 'recent-runs', label: 'Scheduled results' }, { id: 'ownership', label: 'Search ownership' }] : []),
        ...(canCheckRuns && !scheduleUncertain ? [{ id: 'metrics-backfill', label: 'Metrics backfill' }] : []),
        { id: 'originators', label: 'Trace originators' },
      ],
    },
  ];

  return (
    <div className={s.page}>
      <div className={s.header}>
        <PageHeader breadcrumbs={<Breadcrumbs><Breadcrumb>Settings</Breadcrumb></Breadcrumbs>} />
        {(fresh || finished) && <Button variant="secondary" size="sm" disabled={saving} aria-expanded={allSettings} aria-controls="more-settings"
          onClick={() => setAllSettings(value => !value)}>{guided ? 'Show all settings' : 'Show setup only'}</Button>}
      </div>
      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      {settingsLoadError && (
        <StatusBanner kind="error">
          Saved settings could not be loaded, so the app is running on defaults:{' '}
          {settingsLoadError.message}
        </StatusBanner>
      )}

      <div className={guided ? s.wizard : s.layout}>
        {!guided && <aside className={s.navCol}>
          <SettingsNav groups={navGroups} />
        </aside>}

        <div className={s.contentCol}>
          {/* ── Setup ────────────────────────────────────────── */}
          {fresh && <header className={s.guide}>
            <h1>Set up Cribl APM</h1>
            <p>Connect your traces, set up event history and schedule the searches that power your dashboards.</p>
            <div className={s.progress}>
              <Stepper aria-label="Setup progress">
                <Step title="Telemetry" variant={storageVisible ? 'complete' : 'current'} />
                <Step title="Event storage" variant={storageReady ? 'complete' : storageVisible ? 'current' : 'waiting'} />
                <Step title="Schedule searches" variant={storageReady ? 'current' : 'waiting'} />
              </Stepper>
            </div>
          </header>}
          {finished && <section className={s.card} aria-labelledby="finish-heading">
            <div className={s.guide}>
              <h1 tabIndex={-1} id="finish-heading">Setup complete</h1>
              <p>APM verified {inventory?.plan.length} saved searches for <strong>{currentDataset}</strong>.
                Alerts, incidents and deployments will be stored in <strong>{configuredEvents}</strong>.</p>
              <p>Explore traces now. Dashboards fill in as scheduled searches run. After two cycles,
                check exports under Diagnostics → Scheduled results.</p>
              <div className={s.actions}>
                <Link className={s.forward} to="/traces">Find traces</Link>
                <Link to="/services">View services</Link>
              </div>
            </div>
          </section>}
          {installFailures && inventory && !inventory.provisioned && <StatusBanner kind="error">
            Setup is incomplete. {installFailures.length > 0 && <>Unconfirmed searches · {installFailures.join(', ')}. </>}
            Review Search permissions and preview the remaining changes before applying.
          </StatusBanner>}
          {!finished && scheduled && <StatusBanner kind="info">
            Scheduled searches are configured. <Link to="/traces">Explore traces</Link> now.
            Dashboard metrics appear as the searches run.
          </StatusBanner>}

          {conflict && <EventRecovery key={scope} conflict={conflict} current={currentDataset}
            configured={configuredEvents} saving={saving} onSaving={setSaving} onRetry={() => setRetry(n => n + 1)}
            onRestored={({ dataset, eventDataset }) => {
              setFlash('Reconnected to existing APM history.');
              setDraft(dataset);
              eventDatasetStore.set(eventDataset);
              setCurrentDataset(dataset);
            }} />}
          <section id="dataset" className={s.card} aria-labelledby="dataset-heading"
            hidden={guided && (finished || (reviewStep && !dirty))}>
            <h2 id="dataset-heading" className={s.sectionTitle}>Telemetry dataset</h2>
            <p className={s.sectionHelp}>APM requires OpenTelemetry traces in OTLP format.
              Choose the dataset containing individual spans. Logs and native metrics are optional.
              We recommend a Lakehouse Engine for fast queries. Existing Cribl Lake sources also work.
              {firstRun ? ' APM saves this choice when you confirm event storage.'
                : inventory && <> Event history stays on <code>{configuredEvents ?? currentDataset}</code>.
                  Review scheduled searches after saving a change.</>}
            </p>
            {inventory && !firstRun && <div className={s.currentRow}>
              <span className={s.currentLabel}>Active</span>
              <span className={s.currentValue}>{currentDataset}</span>
            </div>}
            <ConnectTelemetry />
            <TelemetrySource draft={draft} onChange={setDraft} saving={saving} eventDataset={configuredEvents} />
            {preview}
            {ready && !inventory && !conflict && <div className={s.checkNotice}>
              {problem ? <>
                <p role="alert">{problem}</p>
                <p>APM needs the full list before changing storage or schedules. You can still preview traces above.</p>
                <Button variant="secondary" onClick={() => setRetry(n => n + 1)}>Retry setup check</Button>
              </> : <p role="status">Checking saved searches now. You can preview traces while this runs.</p>}
            </div>}
            {firstRun && !showStorage && <div className={s.actions}>
              <Button variant="primary" disabled={!valid || saving} onClick={() => setShowStorage(true)}>Continue to event storage</Button>
            </div>}
            {inventory && !firstRun && <>
              <div className={s.actions}>
                <button
                  type="button"
                  className={s.primaryBtn}
                  onClick={handleSave}
                  disabled={!ready || legacyAlert === null || !dirty || !valid || saving}
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
                <button
                  type="button"
                  className={s.secondaryBtn}
                  onClick={handleReset}
                  disabled={!dirty || saving}
                >
                  Reset
                </button>
                {flash && <span className={s.successFlash}>{flash}</span>}
              </div>
            </>}
          </section>

          {storageVisible && <EventStorage hidden={guided && finished}
            key={JSON.stringify([scope, fresh, firstRun && trimmed])}
            telemetry={firstRun ? (valid ? trimmed : '') : currentDataset} current={currentDataset}
            configured={configuredEvents} fresh={fresh} onVerified={storageVerified} saving={saving} onSaving={setSaving} />}

          {scheduleVisible && inventory && !(guided && finished) && <>
            <section className={s.card} aria-labelledby="workload-heading">
              <h2 className={s.sectionTitle} tabIndex={-1} id="workload-heading">Review the workload</h2>
              <SetupPlan key={planKey} volume={inventory.volume} owners={inventory.owners} />
              {ready && <OptionalSchedules installed={inventory.installed} saving={saving} onSaving={setSaving}
                onFailure={() => setScheduleUncertain(true)} onSaved={() => setRetry(n => n + 1)} />}
            </section>
            <div id="provisioning" className={s.card}>
              {legacyAlert === true && <StatusBanner kind="error">
                An older investigation trigger is installed. Ask an administrator to run
                <code> npm run provision -- --dry </code> and review the upgrade before applying it.
              </StatusBanner>}
              {backendAlerts && <p>Backend functions evaluate alerts. Search publishes the results.</p>}
              {incompatibleCadence && <StatusBanner kind="error">
                Choose a 5 or 10 minute cadence before provisioning backend alerts.
              </StatusBanner>}
              {scheduleUncertain && <p role="alert">Reload to confirm the shared schedule choices before applying.</p>}
              {fresh && configuredEvents && !scheduleUncertain && <InstallSchedules key={planKey}
                source={currentDataset} events={configuredEvents} plan={inventory.plan}
                busy={saving || dirty || lowVolumeSaving || streamFilterSaving || cadenceSaving}
                onBusy={setSaving} onFinish={failed => { setInstallFailures(failed); setRetry(n => n + 1); }} />}
              {fresh && dirty && <p role="status">Save or reset the telemetry dataset above before scheduling searches.</p>}
              {installed && !scheduleUncertain && storageReady && legacyAlert === false && !incompatibleCadence && <ProvisioningPanel
                key={JSON.stringify([currentDataset, configuredEvents, currentCadence, currentStreamFilter, currentLowVolume, backendAlerts, keepSeries, inventory?.installed])}
                config={panelConfig(keepSeries, backendAlerts, inventory?.installed)}
                afterReconcile={async http => {
                  const steps = await verifySavedSearches(http);
                  setRevision(n => n + 1);
                  return steps;
                }}
                helpText={
                  <>
                    Scheduled searches read spans from <code>{currentDataset}</code> and
                    publish request counts, latency, status mix and service dependencies to Cribl Metrics.
                    Changing the dataset or filters leaves existing searches unchanged.
                    Preview the changes, review each search and verify the next scheduled run.
                  </>
                }
                dangerHelpText={
                  <>
                    Deletes every <code>criblapm__*</code> saved search from the
                    workspace. Metrics and alert history will stop updating.
                  </>
                }
              />}
            </div>
          </>}

          <div id="more-settings" className={s.more} hidden={guided} inert={saving}>
          <h2 className={s.groupHeading}>Workspace</h2>
          <InvestigationSetup />

      <div id="cadence" className={s.card}>
        <h2 className={s.sectionTitle}>Detection cadence</h2>
        <p className={s.sectionHelp}>
          How often scheduled searches run to refresh the Home page panels
          and the Detected Issues alerts. Lower values detect problems faster
          but use more Cribl Search worker time.
        </p>

        <div className={s.currentRow}>
          <span className={s.currentLabel}>Current</span>
          <span className={s.currentValue}>{cadenceInfo?.label ?? currentCadence}</span>
          <span className={s.cadenceLag}>
            Detection lag: <strong>{cadenceInfo?.lagLabel ?? '~5 minutes'}</strong>
          </span>
        </div>

        <div className={s.field}>
          <label className={s.label} htmlFor="cadence-select">
            Refresh interval
          </label>
          <select
            id="cadence-select"
            className={s.input}
            value={currentCadence}
            onChange={(e) => void handleCadenceChange(e.target.value as CadenceOption)}
            disabled={cadenceSaving}
          >
            {CADENCE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label} — detection lag {opt.lagLabel}
              </option>
            ))}
          </select>
        </div>

        {flash && <span className={s.successFlash}>{flash}</span>}
      </div>

      <div id="low-volume" className={s.card}>
        <h2 className={s.sectionTitle}>Low-volume mode</h2>
        <p className={s.sectionHelp}>
          Error alerts compare the last 15 minutes with the 15 minutes ending
          one hour ago. Steady errors remain visible. A new alert needs a
          sustained increase above normal variation, at least 20 current
          spans and 100 prior spans. Low-volume mode also checks services
          with at least 20 prior spans, two current errors and a 1% error
          rate. It can detect smaller incidents but increases the risk of
          false alarms.
        </p>

        <label className={s.toggleRow}>
          <input
            type="checkbox"
            checked={currentLowVolume}
            disabled={lowVolumeSaving}
            onChange={(e) => void handleLowVolumeToggle(e.target.checked)}
          />
          <div>
            <div className={s.toggleTitle}>Enable low-volume detection</div>
            <div className={s.toggleSub}>
              Off by default. Toggling requires a re-provision below to
              take effect — the alert search bakes in its KQL at
              scheduled-search creation time, so the new arm only
              becomes active after the next deploy or "Reconcile".
            </div>
          </div>
        </label>
      </div>

      {/* ── Filtering & heuristics ───────────────────────── */}
      <h2 className={s.groupHeading}>Filtering &amp; heuristics</h2>
      <p className={s.groupHelp}>
        Heuristic rules that decide what counts as noise or as a real
        error. Affect what shows up on Home; alert pipeline picks them
        up at next deploy.
      </p>

      <div id="noise-filters" className={s.card}>
        <h2 className={s.sectionTitle}>Noise filters</h2>
        <p className={s.sectionHelp}>
          Hide long streams and idle waits from aggregate statistics.
          Slow trace lists keep consumer roots so queue delays remain visible.
          Enabled by default.
        </p>

        <label className={s.toggleRow}>
          <input
            type="checkbox"
            checked={currentStreamFilter}
            disabled={streamFilterSaving}
            onChange={(e) => void handleStreamFilterToggle(e.target.checked)}
          />
          <div>
            <div className={s.toggleTitle}>Hide long-poll / idle-wait traces from aggregates</div>
            <div className={s.toggleSub}>
              Drops individual spans longer than 30s from service percentiles,
              top-operations, and dependency-edge stats, and hides trace-level
              stream/idle-wait patterns from the Home "Slowest trace classes"
              panel. <strong>Search is unaffected</strong> — explicit trace
              searches always return whatever matches.
            </div>
          </div>
        </label>
      </div>

      <div id="error-filtering" className={s.card}>
        <h2 className={s.sectionTitle}>Error filtering</h2>
        <p className={s.sectionHelp}>
          Rules that decide which error spans the Home "Error classes" panel
          surfaces. Disabling a rule shows the rows it was dropping;
          re-enabling re-applies the filter. See{' '}
          <code>HEURISTICS.md</code> for the design and the
          consistency principle.
        </p>
        <div className={s.fieldHelp} style={{ marginBottom: 'var(--cds-space-md)' }}>
          Toggles affect the Home panel on the next reload. The metric layer
          feeding alerts uses the default rules until you redeploy
          (<code>npm run deploy</code>) — the alert pipeline rebuilds its
          KQL at provision time. Mismatch is logged here so you can audit.
        </div>

        {DEFAULT_FILTER_RULES.map((rule) => {
          const isDisabled = !!disabledRules[rule.id];
          return (
            <label key={rule.id} className={s.toggleRow}>
              <input
                type="checkbox"
                checked={!isDisabled}
                disabled={rulesSaving}
                onChange={(e) => void handleRuleToggle(rule.id, !e.target.checked)}
              />
              <div>
                <div className={s.toggleTitle}>
                  <code>{rule.id}</code>{' '}
                  <span className={s.subtitle} style={{ fontWeight: 'normal' }}>
                    scope: {rule.scope}
                  </span>
                </div>
                <div className={s.toggleSub}>{rule.description}</div>
              </div>
            </label>
          );
        })}
      </div>

      {/* ── Diagnostics ──────────────────────────────────── */}
      <h2 className={s.groupHeading}>Diagnostics and optional tools</h2>
      {ready && <section id="setup-status" className={s.card} aria-labelledby="setup-status-heading">
        <h2 id="setup-status-heading" className={s.sectionTitle}>Setup status</h2>
        <p className={s.sectionHelp}>Check the backend directly. Its search counts reflect the app’s access.
          Setup checks the full list separately before changing anything.</p>
        <LifecycleStatus refreshKey={planKey} />
      </section>}
      {canCheckRuns && <>
        <section id="recent-runs" className={s.card}>
          <RecentRuns key={planKey} />
        </section>
        <SearchOwnership />
      </>}
      {canCheckRuns && <DatasetProvisioningPanel />}
      {canCheckRuns && !scheduleUncertain && <div id="metrics-backfill" className={s.card}>
        <h2 className={s.sectionTitle}>Metrics backfill</h2>
        <p className={s.sectionHelp}>Optional. Scheduled searches collect new metrics automatically.</p>
        <MetricsBackfillPanel />
      </div>}

      <div id="originators" className={s.card}>
        <button
          type="button"
          className={s.diagnosticToggle}
          onClick={() => {
            if (!originatorsOpen && (originatorState === 'idle' || originatorState === 'failed')) {
              setOriginatorState('loading');
              listTraceOriginators().then(rows => { setOriginators(rows); setOriginatorState('done'); })
                .catch(() => setOriginatorState('failed'));
            }
            setOriginatorsOpen(o => !o);
          }}
          aria-expanded={originatorsOpen}
        >
          <span className={s.sectionTitle}>Trace originators</span>
          <span className={s.diagnosticChevron} aria-hidden>
            {originatorsOpen ? '▾' : '▸'}
          </span>
        </button>
        {originatorsOpen && (
          <>
        <p className={s.sectionHelp}>
          Auto-detected from each captured trace's root span by the
          <code> criblapm__trace_originators </code> scheduled search.
          Classifications drive the user-trace filter rules above. See{' '}
          <code>HEURISTICS.md</code> for the signal priority.
        </p>
        {originatorState === 'failed' ? <p role="alert">Could not read classifications. Check Search permissions and reopen this section to retry.</p>
        : originatorState === 'loading' ? (
          <div className={s.fieldHelp}>Loading classifications…</div>
        ) : originators.length === 0 ? (
          <div className={s.fieldHelp}>
            No root spans observed in the last 15 minutes. The classifier
            needs ≥ 10 root spans per service to commit a classification.
          </div>
        ) : (
          <table className={s.table}>
            <thead>
              <tr>
                <th>Root service</th>
                <th>Type</th>
                <th style={{ textAlign: 'right' }}>Roots</th>
                <th>Dominant signal</th>
              </tr>
            </thead>
            <tbody>
              {originators.map((o) => {
                const sig =
                  o.signals.browser > 0 ? `${o.signals.browser} browser UA`
                  : o.signals.loadtest > 0 ? `${o.signals.loadtest} synthetic requests`
                  : o.signals.probe > 0 ? `${o.signals.probe} k8s-probe UA`
                  : o.signals.messaging > 0 ? `${o.signals.messaging} messaging roots`
                  : o.signals.session > 0 ? `${o.signals.session} session roots`
                  : o.signals.backend > 0 ? `${o.signals.backend} DB or RPC roots`
                  : '—';
                return (
                  <tr key={o.rootService}>
                    <td><code>{o.rootService}</code></td>
                    <td>
                      <span className={`${s.originatorChip} ${s[`originatorChip_${o.type}`] ?? ''}`}>
                        {o.type}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{o.total}</td>
                    <td>{sig}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
          </>
        )}
      </div>

          </div>{/* more-settings */}
        </div>{/* contentCol */}
      </div>{/* layout */}
    </div>
  );
}
