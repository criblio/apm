import { describe, expect, it, vi } from 'vitest';
import { setCurrentDataset } from '@criblio/app-utils/dataset';
import { applyAppSettings } from '../appSettings';
import { getProvisioningPlan } from '../provisionedSearches';
import { APM_PROVISIONER_CONFIG, reconcile, type PlanAction } from '../provisioner';
import { detachLegacyAlert, inspectLegacyAlert } from '../legacyAlert';

const current = { id: 'criblapm__alert_notify', name: 'Cribl APM - alert notify server investigations' };
const actions: PlanAction[] = [{ kind: 'delete', current }];
const binding = {
  id: current.id + '_Notification_1',
  targets: ['criblapm_cell_webhook'],
  conf: { savedQueryId: current.id },
};
function client(items: unknown[]) {
  return {
    get: vi.fn(async (path: string) => path.includes('/search/saved')
      ? { items: [current], count: 1, totalCount: 1, offset: 0 } : { items }),
    del: vi.fn(async () => ({})), post: vi.fn(), patch: vi.fn(),
  };
}

describe('retired investigation delivery', () => {
  setCurrentDataset('otel');

  it('ignores persisted opt-in and keeps the evaluator and incidents', () => {
    applyAppSettings({ serverInvestigations: true });
    const ids = getProvisioningPlan().map(s => s.id);
    expect(ids).not.toContain(current.id);
    expect(ids).toEqual(expect.arrayContaining(['criblapm__home_alerts', 'criblapm__incident_grouper']));
    expect(APM_PROVISIONER_CONFIG.notifications).toBeUndefined();
    expect(APM_PROVISIONER_CONFIG.notificationTargets).toBeUndefined();
  });

  it('only detaches the old binding and tolerates a retry', async () => {
    const http = client([binding, { id: 'unrelated' }]);
    expect(await inspectLegacyAlert(http, actions)).toBe(true);
    expect(http.del).not.toHaveBeenCalled();
    await detachLegacyAlert(http, actions);
    expect(http.del).toHaveBeenCalledExactlyOnceWith('/m/default_search/notifications/' + binding.id);
    await detachLegacyAlert(client([]), actions);
    expect(http.get.mock.calls.flat().some(path => path.includes('notification-targets'))).toBe(false);
  });

  it.each([[{ ...binding, targets: ['other'] }], [{ ...binding, id: 'custom' }]])(
    'stops before mutation on a custom binding %j', async row => {
      const http = client([binding, row]);
      await expect(reconcile(http)).rejects.toThrow(/custom notifications/);
      expect(http.del).not.toHaveBeenCalled();
      expect(http.post).not.toHaveBeenCalled();
    });

  it('does not delete a search after failed detachment', async () => {
    const http = client([binding]);
    http.del.mockRejectedValue(new Error('denied'));
    await expect(reconcile(http)).rejects.toThrow('denied');
    expect(http.del).toHaveBeenCalledTimes(1);
    expect(http.post).not.toHaveBeenCalled();
  });
});
