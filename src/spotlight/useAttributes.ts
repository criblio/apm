import { useEffect, useState } from 'react';
import { useDataset } from '@criblio/app-utils/dataset';
import { runQuery } from '../api/cribl';
import { attrCatalog, SPOTLIGHT_ATTRIBUTES } from '../api/queries';
import { attributeChoices, sampleWindows } from '../api/telemetry';

const fallback = attributeChoices([], SPOTLIGHT_ATTRIBUTES);
type Sample = { scope: string; retry: number; choices: typeof fallback; error?: string };

// The scheduled lookup can lag a deployment and omits rare keys. Sample
// names only, before probing values, once per visible scope and retry.
export function useAttributes(service: string, earliest: string, latest: string, retry: number, enabled = true) {
  const dataset = useDataset();
  const scope = JSON.stringify([dataset, service, earliest, latest]);
  const [sample, setSample] = useState<Sample>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const windows = sampleWindows(earliest, latest);
    const query = attrCatalog(Math.floor(5000 / windows.length), { service });
    Promise.allSettled(windows.map(([from, to]) => runQuery(query, from, to, 2500, signal)))
      .then(results => {
        if (signal.aborted) return;
        const failed = results.find(r => r.status === 'rejected');
        const rows = results.flatMap(r => r.status === 'fulfilled' ? r.value : []);
        if (!rows.length && failed) throw failed.reason;
        setSample({
          scope, retry, choices: attributeChoices(rows, SPOTLIGHT_ATTRIBUTES),
          error: failed ? 'Some attribute samples failed. Check Search access and retry.' : undefined,
        });
      })
      .catch(err => {
        if (signal.aborted) return;
        setSample(previous => ({
          scope, retry, choices: previous?.scope === scope ? previous.choices : fallback,
          error: `Attribute suggestions may be stale. Check Search access and retry. ${err instanceof Error ? err.message : String(err)}`,
        }));
      });
    return () => controller.abort();
  }, [scope, service, earliest, latest, retry, enabled]);
  const current = sample?.scope === scope ? sample : undefined;
  const failures: Record<string, string> = {};
  if (current?.error) failures['Attribute discovery'] = current.error;
  return {
    ...(current?.choices ?? fallback),
    pending: enabled && current?.retry !== retry,
    failures,
  };
}
