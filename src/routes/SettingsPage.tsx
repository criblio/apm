import { useCallback, useEffect, useState } from 'react';
import { Breadcrumb, Breadcrumbs, Button, PageHeader, Step, Stepper, Switch, TextField } from '@capra/core';
import { useStore } from '@criblio/app-utils/store';
import StatusBanner from '../components/StatusBanner';
import ProvisioningPanel from '@criblio/app-utils/provisioning-panel';
import {
  panelConfig, createBrowserHttpClient, planOnly, verifySavedSearches,
} from '../api/provisioner';
import { inspectEventStorage } from '../api/eventStorage';
import EventStorage from './EventStorage';
import { eventDatasetStore } from '../api/eventDataset';
import DatasetProvisioningPanel from '../components/DatasetProvisioningPanel';
import MetricsBackfillPanel from '../components/MetricsBackfillPanel';
import SettingsSetupStatus, { type Inventory } from './SettingsSetupStatus';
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

/**
 * Common Cribl Cloud dataset names surfaced as quick-pick suggestions.
 * These are the dataset IDs that ship with a typical Cribl deployment.
 * Users can still type any dataset name — the list is just a shortcut.
 */
const DATASET_SUGGESTIONS = [
  'otel',
  'main',
  'default_events',
  'default_logs',
  'default_spans',
  'cribl_logs',
];

const DATASET_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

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
  const [inventory, setInventory] = useState<Inventory>();
  const [revision, setRevision] = useState(0);
  const [scheduleUncertain, setScheduleUncertain] = useState(false);
  const [verifiedPlan, setVerifiedPlan] = useState('');
  const { legacyAlert = null, backendAlerts = false, keepSeries = false, fresh = false } = inventory ?? {};
  const configuredEvents = useStore(eventDatasetStore);
  const [verifiedEvents, setVerifiedEvents] = useState<string>();
  const storageReady = configuredEvents ? verifiedEvents === configuredEvents : !fresh;
  const planKey = JSON.stringify([currentDataset, configuredEvents, revision, currentCadence, currentLowVolume, currentStreamFilter]);
  const scheduled = storageReady && inventory?.provisioned;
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
  const valid = trimmed.length > 0 && DATASET_NAME_PATTERN.test(trimmed);

  async function handleSave() {
    if (!ready || !valid || saving) return;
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
  const datasetField = <>
    <div className={s.field}>
      <TextField
        label="Dataset name"
        id="dataset-input"
        disabled={saving} maxLength={128}
        aria-invalid={!valid}
        type="text"
        value={draft}
        onChange={setDraft}
        placeholder="otel"
        spellCheck={false}
        autoCapitalize="none"
        autoComplete="off"
        list="dataset-suggestions"
      />
      <datalist id="dataset-suggestions">
        {DATASET_SUGGESTIONS.map((d) => (
          <option key={d} value={d} />
        ))}
      </datalist>
      {!valid && trimmed.length > 0 && (
        <div className={s.fieldHelp} style={{ color: 'var(--cds-color-danger)' }}>
          Only letters, numbers, underscore, and hyphen are allowed.
        </div>
      )}
    </div>

    <div className={s.suggestions}>
      {DATASET_SUGGESTIONS.map((d) => (
        <button
          key={d}
          type="button"
          className={`${s.suggestion} ${draft === d ? s.suggestionActive : ''}`}
          disabled={saving} onClick={() => setDraft(d)}
        >
          {d}
        </button>
      ))}
    </div>
  </>;

  const preview = ready && <TelemetryPreview key={trimmed} dataset={valid ? trimmed : ''} active={!dirty} />;
  const navGroups: readonly NavGroup[] = [
    {
      title: 'Setup',
      items: [
        ...(firstRun ? [{ id: 'dataset', label: 'Telemetry dataset' }] : []),
        { id: 'event-storage', label: 'APM event storage' },
        { id: 'provisioning', label: 'Provisioning' },
        ...(!fresh ? [{ id: 'ownership', label: 'Search ownership' }] : []),
        ...(!firstRun ? [{ id: 'dataset-acceleration', label: 'Dataset acceleration' }] : []),
        { id: 'server-investigations', label: 'Server-side investigations' },
      ],
    },
    {
      title: 'Workspace',
      items: [
        ...(!firstRun ? [{ id: 'dataset', label: 'Dataset' }] : []),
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
        { id: 'originators', label: 'Trace originators' },
      ],
    },
  ];

  return (
    <div className={s.page}>
      <div className={s.header}>
        <PageHeader breadcrumbs={<Breadcrumbs><Breadcrumb>Settings</Breadcrumb></Breadcrumbs>} />
      </div>
      {inventory && (fresh || revision > 0) && <div className={s.progress}>
        <Stepper aria-label="Setup progress">
          <Step title="Data and storage" variant={storageReady ? 'complete' : 'current'} />
          <Step title="Schedule searches" variant={scheduled ? 'complete' : storageReady ? 'current' : 'waiting'} />
          <Step title="Verify runs" variant={!scheduled ? 'waiting' : verifiedPlan === planKey ? 'complete' : 'current'} />
        </Stepper>
      </div>}

      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      {settingsLoadError && (
        <StatusBanner kind="error">
          Saved settings could not be loaded, so the app is running on defaults:{' '}
          {settingsLoadError.message}
        </StatusBanner>
      )}

      {ready && <SettingsSetupStatus key={planKey} onPlan={setInventory} firstRun={firstRun} storageReady={storageReady} />}

      <div className={s.layout}>
        <aside className={s.navCol}>
          <SettingsNav groups={navGroups} />
        </aside>

        <div className={s.contentCol}>
          {/* ── Setup ────────────────────────────────────────── */}
          <h2 className={s.groupHeading}>Setup</h2>
          <p className={s.groupHelp}>
            {firstRun ? 'Choose your telemetry source. APM sets up event storage before you provision scheduled searches.'
              : <>Review scheduled searches for <code>{currentDataset}</code>, check dataset compatibility and configure investigations.</>}
          </p>

          {firstRun && <div id="dataset" className={s.card}>
            <h2 className={s.sectionTitle}>Telemetry dataset</h2>
            <p className={s.sectionHelp}>Choose the existing dataset with your OpenTelemetry spans and logs.
              APM saves this choice when you confirm event storage.</p>
            {datasetField}
            {preview}
          </div>}
          {inventory && <section className={s.card} aria-labelledby="workload-heading">
            <h2 className={s.sectionTitle} id="workload-heading">Review the workload</h2>
            <SetupPlan key={planKey} volume={inventory.volume} owners={inventory.owners} />
            {ready && <OptionalSchedules installed={inventory.installed} saving={saving} onSaving={setSaving}
              onFailure={() => setScheduleUncertain(true)} onSaved={() => { setInventory(undefined); setRevision(n => n + 1); }} />}
          </section>}
          {ready && legacyAlert !== null && <EventStorage
            key={JSON.stringify([currentDataset, configuredEvents, fresh, firstRun && trimmed])}
            telemetry={firstRun ? (valid ? trimmed : '') : currentDataset} current={currentDataset}
            configured={configuredEvents} fresh={fresh} onVerified={setVerifiedEvents} saving={saving} onSaving={setSaving} />}

          <div id="provisioning" className={s.card}>
            {legacyAlert === true && <StatusBanner kind="error">
              An older investigation trigger is installed. Ask an administrator to run
              <code> npm run provision -- --dry </code> and review the upgrade before applying it.
            </StatusBanner>}
            {legacyAlert === null && <p>Waiting for a verified scheduled search inventory.</p>}
            {backendAlerts && <p>Backend functions evaluate alerts. Search publishes the results.</p>}
            {incompatibleCadence && <StatusBanner kind="error">
              Choose a 5 or 10 minute cadence before provisioning backend alerts.
            </StatusBanner>}
            {!storageReady && <p>Verify APM event storage before provisioning scheduled searches.</p>}
            {scheduleUncertain && <p role="alert">Reload to confirm the shared schedule choices before applying.</p>}
            {ready && !scheduleUncertain && storageReady && legacyAlert === false && !incompatibleCadence && <ProvisioningPanel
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

          {storageReady && legacyAlert === false && !settingsLoadError && <>
            <section className={s.card}>
              <RecentRuns key={planKey} onCheck={ok => setVerifiedPlan(ok ? planKey : '')} />
            </section>
            {!fresh && <SearchOwnership />}
          </>}

          {!firstRun && <div id="dataset-acceleration" className={s.card}>
            {ready && <DatasetProvisioningPanel />}
          </div>}

          <InvestigationSetup />

          <div id="metrics-backfill" className={s.card}>
            <h2 className={s.sectionTitle}>Metrics backfill</h2>
            {ready && !scheduleUncertain && <MetricsBackfillPanel />}
          </div>

          {/* ── Workspace ────────────────────────────────────── */}
          <h2 className={s.groupHeading}>Workspace</h2>
          <p className={s.groupHelp}>
            Settings the operator adjusts day-to-day — the dataset
            being read from, how often detection refreshes, and where
            alerts get delivered.
          </p>

          {!firstRun && <div id="dataset" className={s.card}>
        <h2 className={s.sectionTitle}>Dataset</h2>
        <p className={s.sectionHelp}>
          Select the Search dataset containing OpenTelemetry spans and logs.
          Cribl Metrics uses the separate <code>metrics</code> dataset.
          {legacyAlert !== null && (!fresh || configuredEvents) && <>
            {' '}Saving keeps APM event history on <code>{configuredEvents ?? currentDataset}</code>.
          </>} After saving, review the scheduled searches in Setup.
        </p>

        <div className={s.currentRow}>
          <span className={s.currentLabel}>Active</span>
          <span className={s.currentValue}>{currentDataset}</span>
        </div>

        {datasetField}
        {preview}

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
      </div>}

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
      <h2 className={s.groupHeading}>Diagnostics</h2>
      <p className={s.groupHelp}>
        Read-only audit views. Operators rarely need these — the
        section is collapsed by default; expand on demand.
      </p>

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

        </div>{/* contentCol */}
      </div>{/* layout */}
    </div>
  );
}
