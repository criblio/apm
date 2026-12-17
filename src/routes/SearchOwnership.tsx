import { useRef, useState } from 'react';
import { Alert, Button } from '@capra/core';
import { createBrowserHttpClient } from '@criblio/app-utils/provisioner';
import { getHandoffPlan } from '../api/handoffPlan';
import { handoff, reviewHandoff } from '../api/searchHandoff';
import s from './SettingsPage.module.css';

type Review = Awaited<ReturnType<typeof reviewHandoff>>;

function SearchTransfer({ id, name }: { id: string; name: string }) {
  const [review, setReview] = useState<Review>();
  const [problem, setProblem] = useState('');
  const [working, setWorking] = useState('');
  const lock = useRef(false);

  async function run(confirmed?: Review) {
    if (lock.current) return;
    lock.current = true;
    setWorking(confirmed ? 'Moving search…' : 'Checking ownership…');
    setProblem('');
    const options = { http: createBrowserHttpClient(), endpoint: '/endpoints/searchHandoff' as const };
    try {
      setReview(confirmed ? await handoff(options, confirmed) : await reviewHandoff(options, id));
    } catch (e) {
      setReview(undefined);
      const reason = e instanceof Error ? e.message : '';
      setProblem(/\(403\)/.test(reason)
        ? 'Access denied. Ask a Search administrator to verify permissions for this search and notifications.'
        : /notification/i.test(reason) ? 'Check the notification bindings with an administrator before migrating.'
        : 'Check the installed version, original definition and owner in Saved Searches. If the search is missing, restore it from Provisioning before retrying.');
    } finally {
      lock.current = false;
      setWorking('');
    }
  }

  return <section aria-label={name}>
    <strong>{name}</strong>
    <p className={s.sectionHelp}><code>{id}</code></p>
    {problem && <Alert appearance="danger" layout="section">{problem}</Alert>}
    <div role="status">
      {working || (review?.state === 'owned' && 'This installation owns the search. Allow a full schedule cycle for results to refresh.')}
    </div>
    {!working && review?.state === 'legacy' ? <>
      <Alert appearance="warning" layout="section">
        Delete <strong>{id}</strong> using your Search permissions and recreate it under APM with the same ID and schedule?
        Deletion cannot be undone. History, cached results and the original owner may be lost.
        Wait for other provisioning work to finish and keep this tab open.
      </Alert>
      <div className={s.investigationActions}>
        <Button variant="secondary" onClick={() => setReview(undefined)}>Cancel</Button>
        <Button variant="primary" onClick={() => void run(review)}>Delete and recreate</Button>
      </div>
    </> : <Button variant="secondary" disabled={!!working} onClick={() => void run()}>
      {review?.state === 'owned' ? 'Check again' : 'Review ownership'}
    </Button>}
  </section>;
}

export default function SearchOwnership() {
  return <div id="ownership" className={s.card}>
    <h2 className={s.sectionTitle}>Scheduled search ownership</h2>
    <p className={s.sectionHelp}>
      If you provisioned from Settings or the CLI, review the private searches that the backend needs.
      APM keeps results private. Review checks the definition and notification bindings without changing them.
    </p>
    {getHandoffPlan().map(({ id, name }) => <SearchTransfer key={id} id={id} name={name} />)}
  </div>;
}
