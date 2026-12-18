import { useState } from 'react';
import { Alert, Button } from '@capra/core';
import { createBrowserHttpClient } from '@criblio/app-utils/provisioner';
import { getHandoffPlan, prerequisites } from '../api/handoffPlan';
import { decisionInputs, sources } from '../api/decisionInputs';
import { handoff, reviewHandoff } from '../api/searchHandoff';
import s from './SettingsPage.module.css';

type Review = Awaited<ReturnType<typeof reviewHandoff>>;

function SearchTransfer({ id, name, busy, select }: {
  id: string; name: string; busy: boolean; select: (id?: string) => void;
}) {
  const [review, setReview] = useState<Review>();
  const [problem, setProblem] = useState('');
  const [working, setWorking] = useState('');
  async function run(confirmed?: Review) {
    if (working || busy) return;
    select(id);
    setWorking(confirmed ? 'Moving search…' : 'Checking ownership…');
    setProblem('');
    const options = { http: createBrowserHttpClient(), endpoint: '/endpoints/searchHandoff' as const };
    try {
      const next = confirmed ? await handoff(options, confirmed) : await reviewHandoff(options, id);
      setReview(next);
      if (next.state === 'owned') select();
    } catch (e) {
      select();
      setReview(undefined);
      const reason = e instanceof Error ? e.message : '';
      setProblem(/\(403\)/.test(reason)
        ? 'Access denied. Ask a Search administrator to check saved search, private job, lookup and notification access.'
        : /^(Move and verify the required input first|Check the latest |Check for usable scheduled output|Wait for the next scheduled run)/.test(reason) ? reason
        : /notification/i.test(reason) ? 'Check the notification bindings with an administrator before migrating.'
        : 'Check the installed version, original definition and owner in Saved Searches. If the search is missing, restore it from Provisioning before retrying.');
    } finally {
      setWorking('');
    }
  }

  return <section aria-label={name} className={s.transfer}>
    <strong>{name}</strong>
    <p className={s.sectionHelp}><code>{id}</code></p>
    {!!prerequisites(id).length && <p className={s.sectionHelp}>
      First verify a completed app-owned run for {prerequisites(id).join(' and ')}.
    </p>}
    {problem && <Alert appearance="danger" layout="section">{problem}</Alert>}
    <div role="status">
      {working || (review?.state === 'owned' && 'This installation owns the search. Allow a full schedule cycle for results to refresh.')}
    </div>
    {!working && review?.state === 'legacy' ? <>
      <Alert appearance="warning" layout="section">
        Delete <strong>{id}</strong> using your Search permissions and recreate it under APM with the same ID and schedule?
        Deletion cannot be undone. History, cached results and the original owner may be lost. Private cached data may become unavailable to other readers.
        {id === sources.alerts && ' This search writes alert events. A failed transfer can interrupt detection. Verify the next stored evaluation before continuing. '}
        {id === decisionInputs.id && ' Private operator-owned incident results may disappear from the comparison. '}
        Wait for other provisioning work to finish and keep this tab open.
      </Alert>
      <div className={s.investigationActions}>
        <Button variant="secondary" onClick={() => { setReview(undefined); select(); }}>Cancel</Button>
        <Button variant="primary" onClick={() => void run(review)}>Delete and recreate</Button>
      </div>
    </> : <Button variant="secondary" disabled={busy || !!working} onClick={() => void run()}>
      {review?.state === 'owned' ? 'Check again' : 'Review ownership'}
    </Button>}
  </section>;
}

export default function SearchOwnership() {
  const [selected, select] = useState<string>();
  return <div id="ownership" className={s.card}>
    <h2 className={s.sectionTitle}>Scheduled search ownership</h2>
    <p className={s.sectionHelp}>
      If you provisioned from Settings or the CLI, move the three inputs before the alert evaluator and its comparison.
      Keep the incident searches with the operator. The comparison can verify alerts while incident data remains incomplete.
      Review checks the definition and notifications without changing them.
      Work down the list one search at a time. Check each private run in Search History before moving the next input.
    </p>
    {getHandoffPlan().map(({ id, name }) =>
      <SearchTransfer key={id} id={id} name={name} busy={!!selected && selected !== id} select={select} />)}
  </div>;
}
