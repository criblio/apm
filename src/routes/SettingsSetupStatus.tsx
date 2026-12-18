/**
 * Setup status card — shown at the top of the Settings page so
 * first-time installers immediately see whether the required
 * provisioning steps have run.
 *
 * Reuses the same checks the global ProvisioningBanners component
 * uses (`planOnly()` and `getDatasetStatus()`), but renders them as
 * a compact stand-alone summary card with anchor links to the
 * relevant Settings sections.
 */
import { useEffect, useState } from 'react';
import { createBrowserHttpClient } from '@criblio/app-utils/provisioner';
import { getEventDataset } from '../api/eventDataset';
import { getCurrentDataset } from '@criblio/app-utils/backend-state';
import { planOnly, type PlanAction } from '../api/provisioner';
import { getStatus as getDatasetStatus } from '../api/datasetProvisioner';
import { retiringAlert } from '../api/legacyAlert';
import LifecycleStatus from './LifecycleStatus';
import s from './SettingsSetupStatus.module.css';

interface CheckState {
  loading: boolean;
  ok: boolean;
  detail: string;
}

export default function SettingsSetupStatus({ onPlan, storageReady }: { storageReady: boolean; onPlan: (legacy: boolean, backend: boolean, fresh: boolean) => void }) {
  const [searches, setSearches] = useState<CheckState>({
    loading: true,
    ok: false,
    detail: 'Checking…',
  });
  const [dataset, setDataset] = useState<CheckState>({
    loading: true,
    ok: false,
    detail: 'Checking…',
  });

  useEffect(() => {
    let cancelled = false;
    const http = createBrowserHttpClient();

    void planOnly(http)
      .then(({ actions, backend, current }) => {
        if (cancelled) return;
        const legacy = retiringAlert(actions);
        onPlan(legacy, backend, current.length === 0);
        const missing = actions.filter(
          (a: PlanAction) => a.kind === 'create' || a.kind === 'update',
        );
        setSearches({
          loading: false,
          ok: !legacy && missing.length === 0,
          detail:
            legacy ? 'Retire the legacy investigation trigger before provisioning' : missing.length === 0
              ? 'All scheduled searches provisioned'
              : `${missing.length} action${missing.length === 1 ? '' : 's'} pending`,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setSearches({
          loading: false,
          ok: false,
          detail: `Could not check: ${err instanceof Error ? err.message : String(err)}`,
        });
      });

    void getDatasetStatus(http)
      .then((status) => {
        if (cancelled) return;
        if (status.kind !== 'managed') {
          setDataset({ loading: false, ok: status.kind === 'manual' || getEventDataset() !== getCurrentDataset(), detail: status.detail });
          return;
        }
        if (status.ruleset.reason === 'fetch-failed') {
          setDataset({ loading: false, ok: false, detail: 'Could not read the dataset ruleset. Check App Settings → Permissions.' });
          return;
        }
        const ok = status.ruleset.ok && status.acceleratedFields.ok;
        const issues: string[] = [];
        if (!status.ruleset.ok) issues.push('dataset ruleset');
        if (!status.acceleratedFields.ok) issues.push('accelerated fields');
        setDataset({
          loading: false,
          ok,
          detail: ok
            ? 'Ruleset + accelerated fields applied'
            : `Missing: ${issues.join(', ')}`,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setDataset({
          loading: false,
          ok: false,
          detail: `Could not check: ${err instanceof Error ? err.message : String(err)}`,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [onPlan]);

  const allOk = storageReady && searches.ok && dataset.ok && !searches.loading && !dataset.loading;

  return (
    <section className={`${s.card} ${allOk ? s.cardOk : ''}`} aria-labelledby="setup-status-heading">
      <header className={s.header}>
        <h2 id="setup-status-heading" className={s.title}>
          Setup status
        </h2>
        <p className={s.subtitle}>
          Check the backend, scheduled searches and storage for the selected dataset.
        </p>
      </header>

      <ul className={s.checks}>
        <LifecycleStatus />
        {!storageReady && <CheckRow
          state={{ loading: false, ok: false, detail: 'Verify the log dataset for alerts, incidents and deployments.' }}
          label="Event storage" anchor="event-storage" anchorLabel="APM event storage"
        />}
        <CheckRow
          state={searches}
          label="Scheduled searches"
          anchor="provisioning"
          anchorLabel="Provisioning"
        />
        <CheckRow
          state={dataset}
          label="Dataset compatibility"
          anchor="dataset-acceleration"
          anchorLabel="Dataset acceleration"
        />
      </ul>
    </section>
  );
}

function CheckRow({
  state,
  label,
  anchor,
  anchorLabel,
}: {
  state: CheckState;
  label: string;
  anchor: string;
  anchorLabel: string;
}) {
  const tone = state.loading ? 'loading' : state.ok ? 'ok' : 'warn';
  return (
    <li className={`${s.check} ${s[`check_${tone}`]}`}>
      <span className={s.checkIcon} aria-hidden>
        {state.loading ? '…' : state.ok ? '✓' : '!'}
      </span>
      <div className={s.checkBody}>
        <div className={s.checkLabel}>{label}</div>
        <div className={s.checkDetail}>{state.detail}</div>
      </div>
      {!state.ok && !state.loading && (
        <a className={s.checkAction} href={`#${anchor}`}>
          Jump to {anchorLabel} →
        </a>
      )}
    </li>
  );
}
