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
import { getStatus as getDatasetStatus } from '../api/datasetProvisioner';
import { CONFIGURATION_PATH } from '../routes/paths';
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
      if (!ready || location.pathname === CONFIGURATION_PATH) return [];
      const http = createBrowserHttpClient();
      return [
        async () => {
          const { actions } = await planOnly(http);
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
          const status = await getDatasetStatus(http);
          if (status.kind === 'lake' && getEventDataset() === dataset && (location.pathname === '/alerts' || location.pathname.startsWith('/incident/'))) {
            return { id: 'lake-events', tone: 'warning', title: 'Event history unavailable', body: status.detail };
          }
          if (status.kind !== 'managed') return null;
          if (status.ruleset.reason === 'fetch-failed') {
            return { id: 'dataset-access', tone: 'info', title: 'Could not check dataset acceleration',
              body: 'Check access to the default dataset ruleset in App Settings → Permissions.' };
          }
          const needsAttention =
            !status.ruleset.ok || !status.acceleratedFields.ok;
          if (!needsAttention) return null;
          return {
            id: 'dataset-acceleration',
            tone: 'info',
            title: 'Dataset acceleration not configured',
            body: (
              <>
                APM can read <code>{dataset}</code> without acceleration.
                Review field flattening and accelerated fields in Settings to speed up queries.
              </>
            ),
          };
        },
      ];
    },
    [ready, dataset, location.pathname],
  );

  const banners = useProvisioningBanners(sources);

  // Suppress on the Configuration page itself — the panels there
  // already tell the user what's missing, and the banner pointing at
  // the page they're on adds noise.
  if (location.pathname === CONFIGURATION_PATH) return null;
  if (banners.length === 0) return null;

  return (
    <div className={s.stack}>
      {banners.map((b) => (
        <Banner key={b.id} {...b}>
          <Link to={CONFIGURATION_PATH} className={s.bannerAction}>
            Open settings
          </Link>
        </Banner>
      ))}
    </div>
  );
}
