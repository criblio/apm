import { activeId, monitoringPath } from '../api/applicationScope';
import { installationLink, SETUP_PATH } from './paths';
import { useState } from 'react';
import { Button } from '@capra/core';
import { createBrowserHttpClient } from '../api/provisioner';
import { previewStartOver, startOver, type PreviousSource, type StartOverPlan } from '../api/startOver';
import s from './SettingsPage.module.css';

type Props = {
  previous: PreviousSource;
  installed: string;
  selected: string;
  saving: boolean;
  onSaving: (value: boolean) => void;
  onCancel: () => void;
  onComplete: () => void;
};

export default function StartOver({ previous, installed, selected, saving, onSaving, onCancel, onComplete }: Props) {
  const [plan, setPlan] = useState<StartOverPlan>();
  const [next, setNext] = useState('');
  const [progress, setProgress] = useState('');
  const [failure, setFailure] = useState('');

  async function review() {
    if (saving) return;
    onSaving(true);
    setFailure('');
    setProgress('Checking storage, scheduled searches and notifications…');
    try {
      setPlan(await previewStartOver(createBrowserHttpClient(), previous, selected));
    } catch (e) {
      setFailure(e instanceof Error && !e.message.startsWith('GET ') ? e.message : 'Check Search access and retry the review.');
    } finally {
      onSaving(false);
      setProgress('');
    }
  }

  async function confirm() {
    if (!plan || saving || failure || plan.dataset !== selected) return;
    onSaving(true);
    setProgress('Checking the reviewed settings…');
    try {
      await startOver(createBrowserHttpClient(), plan, setProgress);
      if (plan.replacement) setNext(installationLink(monitoringPath(plan.replacement.row.id) + SETUP_PATH));
      else onComplete();
    } catch (e) {
      const reason = e instanceof Error && !e.message.startsWith('GET ') ? e.message : 'Check Search access.';
      setFailure(reason + ' Setup stopped. Some resources may already have changed. Reload Configuration before continuing.');
    } finally {
      onSaving(false);
      setProgress('');
    }
  }

  if (next) return <p role="status">The previous registration has been retired. <a target="_top" href={next}>Continue setup</a></p>;
  return <div className={s.checkNotice}>
    <strong>Start over with {selected}</strong>
    <p>Changing the telemetry dataset starts a new APM setup for everyone.
      {installed !== selected && <> The previous source was <code>{installed}</code>.</>} This removes the previous
      alert, incident and deployment history from APM and resets baselines and derived metrics. {activeId ? 'The application keeps its display name.' : 'The new application starts with the dataset name.'} Old application links expire. Returning to the old source starts over again.</p>
    {plan && <>
      <p>Create <code>{plan.storage.id}</code> for new events and update <code>{plan.replacement ? 'applications/registry (' + activeId + ' → ' + plan.replacement.row.id + ')' : 'settings/app'}</code> to use <strong>{selected}</strong>.
        Storage charges may apply. Existing source and event datasets stay in Search under their retention policies.</p>
      {plan.rows.length > 0 && <>
        <p>This permanently deletes the following {plan.rows.length} saved searches. Cached results, schedules and
          ownership and custom edits will be lost. Alerting pauses until you finish setup and create new searches.
          Fresh setup uses scheduled Search for alerts.</p>
        <ul className={s.resetList} tabIndex={0} aria-label="Searches to delete">
          {plan.rows.map(row => <li key={row.id}><code>{row.id}</code></li>)}
        </ul>
      </>}
      <p>This change cannot be undone.</p>
    </>}
    {progress && <p role="status">{progress}</p>}
    {failure && <p role="alert">{failure}</p>}
    {!(plan && failure) && <div className={s.actions}>
      <Button variant="secondary" disabled={saving} onClick={() => { setPlan(undefined); onCancel(); }}>Cancel</Button>
      {plan ? <Button variant="primary" appearance="danger" disabled={saving} onClick={confirm}>{'Start over with ' + selected}</Button>
        : <Button variant="primary" disabled={saving} onClick={review}>Review changes</Button>}
    </div>}
  </div>;
}
