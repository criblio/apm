import { useEffect, useState } from 'react';
import { ProvisionPlanError } from '@criblio/app-utils/provision-guard';
import { installedGroups } from '../api/scheduleOptions';
import { ownerSummary, workload } from '../api/setupReadiness';
import { createBrowserHttpClient, legacySeries, planOnly } from '../api/provisioner';
import { retiringAlert } from '../api/legacyAlert';
import { EventBindingConflict } from '../api/eventBinding';

async function inspect(signal: AbortSignal) {
  // The shared client has no abort option. Bind only the inventory reads
  // to this attempt, including later pages in a large workspace.
  const { actions, backend, current, plan } = await planOnly({
    ...createBrowserHttpClient(),
    async get(path) {
      const response = await fetch(window.CRIBL_API_URL + path, { signal });
      if (!response.ok) throw Error('Saved searches HTTP ' + response.status);
      return response.json();
    },
  });
  const legacyAlert = retiringAlert(actions);
  return {
    plan, legacyAlert, backendAlerts: backend, fresh: current.length === 0,
    provisioned: !legacyAlert && actions.every(a => a.kind === 'noop'),
    keepSeries: current.some(row => row.id === legacySeries),
    installed: installedGroups(current), owners: ownerSummary(current), volume: workload({ plan, backend }),
  };
}

export type Inventory = Awaited<ReturnType<typeof inspect>>;

function explain(error: unknown) {
  const reason = error instanceof Error ? error.message : '';
  if (/^Saved searches HTTP (401|403)$/.test(reason)) {
    return 'Saved search access denied. Ask an administrator to check saved search read access in App Settings → Permissions.';
  }
  if (error instanceof EventBindingConflict) return 'APM settings and existing searches use different event datasets. Review event history in Configuration.';
  if (reason.startsWith('Backend alerts require') || reason.startsWith('Review the backend alert results')) return reason;
  if (error instanceof ProvisionPlanError) return 'The schedule plan failed validation. Check the saved dataset and cadence with an administrator.';
  if (reason.includes('inventory') || error instanceof SyntaxError) {
    return 'Search returned an incomplete or inconsistent list of saved searches. Retry, then ask an administrator to check Search pagination and visibility.';
  }
  return 'Could not list saved searches. Check Search availability and retry.';
}

type Result = { inventory?: Inventory; problem?: string; conflict?: EventBindingConflict };

export function useSetupInventory(ready: boolean, key: string, refresh: number): Result {
  const [result, setResult] = useState<Result & { key: string }>();
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    // A host proxy may never settle the promise, even after cancellation.
    const timer = setTimeout(() => {
      controller.abort();
      setResult({ key, problem: 'Search took too long to list saved searches. Check the connection and retry.' });
    }, 10_000);
    void inspect(controller.signal).then(
      inventory => { if (!controller.signal.aborted) setResult({ key, inventory }); },
      error => { if (!controller.signal.aborted) setResult({ key, problem: explain(error),
        conflict: error instanceof EventBindingConflict ? error : undefined }); },
    ).finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [ready, key, refresh]);
  // Never enable a write based on another dataset, plan or retry attempt.
  return ready && result?.key === key ? result : {};
}
