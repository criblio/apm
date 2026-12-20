/** Recheck the saved plan and selected dataset after navigation. */
import { useMemo } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Banner,
  useProvisioningBanners,
  type ProvisioningBannerSource,
} from '@criblio/app-utils/provisioning-banner';
import { createBrowserHttpClient } from '@criblio/app-utils/provisioner';
import { getEventDataset } from '../api/eventDataset';
import { useDataset } from '@criblio/app-utils/dataset';
import { useStore } from '@criblio/app-utils/store';
import { settingsReady } from '../api/appSettings';
import { pendingMetrics, planOnly, type PlanAction } from '../api/provisioner';
import { accelerationTarget } from '../api/datasetProvisioner';
import { CONFIGURATION_PATH, SETUP_PATH } from '../routes/paths';
import s from './ProvisioningBanners.module.css';

export default function ProvisioningBanners() {
  const location = useLocation();
  // Keyed to the dataset: planOnly() builds the desired KQL from
  // getCurrentDataset(), so the diff must be recomputed when the
  // KV-loaded (or user-changed) dataset arrives. Without this dep
  // the check races the async settings load and compares the
  // server's plan against one built from the wrong dataset.
  const dataset = useDataset();
  const ready = useStore(settingsReady);
  const sources = useMemo<ProvisioningBannerSource[]>(
    () => {
      if (!ready || location.pathname === CONFIGURATION_PATH || location.pathname === SETUP_PATH) return [];
      const http = createBrowserHttpClient();
      return [
        async () => {
          const plan = await planOnly(http).catch(() => null);
          if (!plan) return {
            id: 'setup-check', tone: 'info', title: 'Could not check scheduled searches',
            body: 'Open Settings to retry the setup check and verify access.',
          };
          const { current, actions } = plan;
          if (!current.length) return {
            id: 'first-run', tone: 'info', title: 'Set up Cribl APM',
            body: 'Choose your telemetry dataset, verify event storage and schedule searches.',
          };
          const missing = actions.filter(
            (a: PlanAction) => a.kind === 'create' || a.kind === 'update',
          );
          if (missing.length === 0) return null;
          const panels = pendingMetrics(missing);
          return {
            id: 'saved-searches',
            tone: 'warning',
            title: 'Scheduled searches not fully provisioned',
            body: (
              <>
                Review {missing.length} scheduled {missing.length === 1 ? 'search' : 'searches'} for{' '}
                <code>{dataset}</code> in Settings.
                {panels.length > 0 && ` Data may be missing or stale for ${panels.join(', ')} until the updated searches run.`}
              </>
            ),
          };
        },
        async () => {
          // Acceleration is optional and belongs in Diagnostics. Only legacy
          // event readers need to check the source type during navigation.
          if (getEventDataset() !== dataset ||
              (location.pathname !== '/alerts' && !location.pathname.startsWith('/incident/'))) return null;
          const status = await accelerationTarget(http);
          return status.kind === 'lake'
            ? { id: 'lake-events', tone: 'warning', title: 'Event history unavailable', body: status.detail }
            : null;
        },
      ];
    },
    [ready, dataset, location.pathname],
  );

  const banners = useProvisioningBanners(sources);

  // Suppress on the Configuration page itself — the panels there
  // already tell the user what's missing, and the banner pointing at
  // the page they're on adds noise.
  if (location.pathname === CONFIGURATION_PATH || location.pathname === SETUP_PATH) return null;
  if (banners.length === 0) return null;

  return (
    <div className={s.stack}>
      {banners.map((b) => (
        <Banner key={b.id} {...b}>
          <Link to={b.id === 'first-run' ? SETUP_PATH : CONFIGURATION_PATH} className={s.bannerAction}>
            {b.id === 'first-run' ? 'Open setup guide' : 'Open settings'}
          </Link>
        </Banner>
      ))}
    </div>
  );
}
