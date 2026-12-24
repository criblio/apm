import { useCallback, useMemo, useState } from 'react';
import { SourceLink } from '../components/SourceLink';
import { Button } from '@capra/core';
import { useDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import { useStore } from '@criblio/app-utils/store';
import { durationMs, TIME_RANGES } from '@criblio/app-utils/time';
import { eventDatasetStore } from '../api/eventDataset';
import { settingsReady } from '../api/appSettings';
import { activeId } from '../api/applicationScope';
import { installedApplication } from '../api/applications';
import { readSignals, type SignalLink } from '../api/mappedSignals';
import { readService, viewLimit } from '../api/mappedServiceReads';
import { evidenceSignals } from '../api/mappedServices';
import { usePanelRead } from '../hooks/usePanelRead';
import { applicationPath, mappedPath, signalPath } from './paths';
import { labels } from './useMappingTask';
import { Detail } from './MappedServices';
import StatusBanner from '../components/StatusBanner';
import InvestigateButton from '../components/InvestigateButton';
import s from './MappedLogs.module.css';

// On monitored pages the source identity comes from hydrated settings. URL
// parameters may filter a service but must never supply an application ID.
export default function LinkedSources({ range, service }: { range: string; service?: string }) {
  const dataset = useDataset();
  const eventDataset = useStore(eventDatasetStore);
  const ready = useStore(settingsReady);
  const failed = useDatasetLoadError();
  const app = useMemo(() => {
    const primary = installedApplication({ dataset, eventDataset });
    return activeId ? { ...primary, id: activeId } : primary;
  }, [dataset, eventDataset]);
  const load = useCallback(
    (signal: AbortSignal) => readSignals(app, AbortSignal.any([signal, AbortSignal.timeout(10000)])),
    [app],
  );
  const links = usePanelRead(ready && !failed ? load : null, 0);
  if (links.error)
    return (
      <StatusBanner kind="error">
        Unable to check additional sources. Check application access and Data sources.
      </StatusBanner>
    );
  if (!links.data?.length || !TIME_RANGES.some((r) => r.value === range)) return null;
  const available = links.data;
  const query = '?' + new URLSearchParams(service ? { service, range } : { range });
  return (
    <section className={s.dashboard} aria-label="Additional telemetry">
      <div className={s.top}>
        <div className={s.controls}>
          <strong>Additional telemetry</strong>
          {available.map((link) => (
            <SourceLink
              key={link.view}
              to={
                (service && link.type === 'logs'
                  ? mappedPath(app.id, link.view, 'logs')
                  : signalPath(app.id, link)) + query
              }
            >
              {labels[link.type]} · {link.view}
            </SourceLink>
          ))}
        </div>
        <div className={s.controls}>
          <SourceLink to={mappedPath(app.id, available[0].view, 'services') + query}>
            Explore services
          </SourceLink>
          <SourceLink to={applicationPath(app.id) + '/sources'}>Data sources</SourceLink>
        </div>
      </div>
      {service && (
        <ServiceSources
          key={JSON.stringify([app.id, service, range])}
          service={service}
          range={range}
          links={available}
          id={app.id}
        />
      )}
    </section>
  );
}

function ServiceSources({
  service,
  range,
  links,
  id,
}: {
  service: string;
  range: string;
  links: SignalLink[];
  id: string;
}) {
  const seconds = durationMs(range, 3600000) / 1000;
  const [revision, refresh] = useState(0);
  const load = useCallback(
    (signal: AbortSignal) => readService(links, service, seconds, signal),
    [links, service, seconds],
  );
  const { loading, error, data } = usePanelRead(revision ? load : null, revision);
  const signals = data && !error && !loading ? evidenceSignals(data) : [];
  return (
    <>
      <div className={s.controls}>
        <Button size="sm" variant="secondary" disabled={loading} onClick={() => refresh((n) => n + 1)}>
          {loading
            ? 'Checking linked views…'
            : revision
              ? 'Refresh linked evidence'
              : 'Compare linked evidence'}
        </Button>
        {links.length > viewLimit && <span>Includes the first {viewLimit} views.</span>}
        {!!signals.length && (
          <InvestigateButton
            label="Investigate with linked evidence"
            seed={{
              service,
              earliest: range,
              latest: 'now',
              knownSignals: signals,
              serviceReview: {},
              question:
                'Investigate this service using the supplied aggregate observations alongside the monitored dataset. Keep each source separate and explain gaps. Query only the monitored dataset.',
            }}
          />
        )}
      </div>
      {error && (
        <StatusBanner kind="error">
          {error} {data && 'Previous results may be stale.'}
        </StatusBanner>
      )}
      {data?.some((row) => row.unavailable) && (
        <StatusBanner kind="error">
          Some linked views are unavailable. Check Data sources and Search access.
        </StatusBanner>
      )}
      {data && (
        <Detail
          readings={data}
          service={service}
          seconds={seconds}
          range={range}
          route={(link, panel, name) =>
            mappedPath(id, link.view, panel) + '?' + new URLSearchParams({ range, service: name || service })
          }
        />
      )}
    </>
  );
}
