import { activeId, scope } from '../api/applicationScope';
import { useState } from 'react';
import { Button, Switch } from '@capra/core';
import { useStore } from '@criblio/app-utils/store';
import { loadAppSettings, saveAppSettings } from '../api/appSettings';
import { groups, installedGroups, optionsStore, scheduleOptions } from '../api/scheduleOptions';
import { createBrowserHttpClient, planOnly } from '../api/provisioner';
import { getProvisioningPlan } from '../api/provisionedSearches';
import { scheduleStartsPerDay } from '../api/scheduleVolume';
import type { Inventory } from './useSetupInventory';
import s from './SetupGuide.module.css';

const choices = [
  { key: 'omitMessaging', group: 'messaging', title: 'Messaging dependencies',
    help: 'Keep for brokers and queues. Skipping omits scheduled topic edges, message rates and messaging latency.' },
  { key: 'omitComparison', group: 'comparison', title: 'Alert comparison diagnostics',
    help: 'Keep for manual comparisons during alert migration. Skipping leaves alert evaluation and incident grouping intact.' },
] as const;
type Choice = typeof choices[number];

export function OptionalSchedules({ installed, saving, onSaving, onSaved, onFailure }: Pick<Inventory, 'installed'> & {
  saving: boolean; onSaving: (pending: boolean) => void; onSaved: () => void; onFailure: () => void;
}) {
  const options = useStore(optionsStore);
  const [pending, setPending] = useState<Choice>();
  const [failed, setFailed] = useState(false);
  const definitions = getProvisioningPlan();
  const affected = (group: Choice['group']) => definitions.filter(row => groups[group].includes(row.id));
  async function save({ key, group }: Choice) {
    onSaving(true);
    try {
      const { current } = await planOnly(createBrowserHttpClient());
      const before = scheduleOptions(await loadAppSettings());
      if (installedGroups(current)[group] || before[key] !== options[key]) throw Error('Inventory changed');
      const next = !before[key];
      await saveAppSettings({ [key]: next });
      const actual = scheduleOptions(await loadAppSettings());
      if (actual[key] !== next) throw Error('Unverified setting');
      optionsStore.set(actual);
      onSaved();
    } catch {
      setFailed(true);
      onFailure();
    } finally {
      onSaving(false);
      setPending(undefined);
    }
  }
  return <details className={s.plan}>
    <summary>Optional schedules</summary>
    <p>Choose before Apply. You can add skipped groups later. Installed groups stay enabled to protect existing readers.</p>
    {choices.filter(choice => !activeId || choice.group !== 'comparison').map(choice => {
      const { group, title, key, help } = choice;
      const rows = affected(group);
      const starts = rows.reduce((total, row) => total + scheduleStartsPerDay(row.schedule), 0);
      return <div key={group} className={s.result}>
        <div className={s.actions}>
          <Switch aria-label={title} checked={installed[group] || !options[key]}
            disabled={installed[group] || !!pending || saving || failed}
            onChange={() => setPending(choice)} />
          <strong>{title}</strong>
          {starts.toLocaleString()} starts/day {installed[group] && '· Installed'}
        </div>
        <p>{help}</p>
        {pending === choice && <>
          <p>Update shared {scope.settings} to {options[key] ? 'include' : 'skip'} {rows.map(row => row.id).join(', ')}?
            This saves the plan for all installers. Provisioning is a separate step.</p>
          <div className={s.actions}>
            <Button variant="primary" size="sm" disabled={saving} onClick={() => save(choice)}>Save schedule choice</Button>
            <Button variant="secondary" size="sm" disabled={saving} onClick={() => setPending(undefined)}>Cancel</Button>
          </div>
        </>}
      </div>;
    })}
    {failed && <p role="alert" className={s.problem}>Could not confirm the saved plan. Reload to check settings and installed searches before applying.</p>}
  </details>;
}
