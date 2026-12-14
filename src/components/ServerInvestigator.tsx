import { useCallback, useEffect, useRef, useState } from 'react';
import { AgentPrompt, Button, RecommendedAction, Tag } from '@capra/core';
import { useDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import {
  decideApproval, type InvestigationResult, type Approval, questionScope, questionLimit, startSession, waitForReport, type Selection, type ServerReport,
} from '../api/serverInvestigator';
import { investigationLaunch } from '../hooks/useInvestigate';
import { usePanelRead } from '../hooks/usePanelRead';
import StatusBanner from './StatusBanner';
import InvestigationsSidebar, { type SessionPreview } from './InvestigationsSidebar';
import type { InvestigationSeed } from '../api/agentContext';
import s from './ServerInvestigator.module.css';

const suggestions = [
  'Which services have more errors than usual in the last 15 minutes?',
  'Where did p95 latency increase in the last 30 minutes?',
  'Which downstream calls are failing right now?',
];

function Report({ report }: { report: ServerReport }) {
  return (
    <article className={s.report}>
      <div className={s.row}>
        <h2>{report.headline}</h2>
        <Tag color="info">{'Confidence · ' + report.confidence}</Tag>
      </div>
      <p>{report.conclusion}</p>
      <h3>Evidence</h3>
      {!report.evidence.length && <p className={s.muted}>No supporting evidence was returned.</p>}
      {report.evidence.map(({ source, window, finding }, i) => (
        <div key={i} className={s.finding}>
          <div className={s.muted}>{source} · {window}</div>
          {finding}
        </div>
      ))}
      {!!report.gaps.length && <><h3>Gaps</h3><ul>{report.gaps.map((line, i) => <li key={i}>{line}</li>)}</ul></>}
      {!!report.nextSteps.length && <><h3>Next steps</h3><ol>{report.nextSteps.map((line, i) => <li key={i}>{line}</li>)}</ol></>}
    </article>
  );
}

function formatBound(bound: string) {
  return /^\d{10}$/.test(bound) ? new Date(Number(bound) * 1000).toLocaleString() : bound;
}

function SessionReport({ selected, onResult }: {
  selected: Selection;
  onResult: (id: string, result: InvestigationResult) => void;
}) {
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [searches, setSearches] = useState<NonNullable<Approval['search']>[]>([]);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const load = useCallback(async (signal: AbortSignal) => {
    const result = await waitForReport(selected, signal, search => setSearches(prev => [...prev, search]));
    if (!signal.aborted) onResult(selected.sessionId, result);
    return result;
  }, [selected, onResult]);
  const { data, error, loading } = usePanelRead(load, revision);
  const approval = data?.approval;
  const scope = data ?? questionScope(selected.message);

  async function reject() {
    if (!approval || pending.current || loading || error || failure) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    try {
      await decideApproval(selected, approval, 'reject', controller.signal);
      if (controller.signal.aborted) return;
      setRevision(n => n + 1);
    } catch (err) {
      if (!controller.signal.aborted) setFailure(err instanceof Error ? err.message : 'Could not confirm your decision.');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <div className={s.reading}>
      {scope.question && <div className={s.question}>
        <p>{scope.question}</p>
        <span className={s.muted}>{scope.dataset}
          {scope.earliest && scope.latest && ' · ' + formatBound(scope.earliest) + ' to ' + formatBound(scope.latest)}
        </span>
      </div>}
      {searches.length > 0 && <details className={s.searches}>
        <summary>{searches.length} {searches.length === 1 ? 'Search' : 'Searches'} approved automatically</summary>
        {searches.map((job, i) => <div key={i}>
          <strong>{job.dataset}</strong> · {formatBound(job.earliest)} to {formatBound(job.latest)}
          <pre>{job.query}</pre>
        </div>)}
      </details>}
      {loading && <div role="status" className={s.progress}>
        <strong>Investigating…</strong>
        <p>Scoped Searches run automatically while this session is open. Return from Recent sessions to resume.</p>
      </div>}
      {(error || failure) && <>
        <StatusBanner kind="error">{error || failure}</StatusBanner>
        <Button variant="secondary" onClick={() => { setFailure(''); setRevision(n => n + 1); }}>Check again</Button>
      </>}
      {!loading && !error && !failure && approval &&
        <section className={s.review} aria-label="Review request">
          <h2>Request outside the allowed scope</h2>
          <p>APM stopped because this request failed the Search checks. Reject it to let the agent continue without this action.</p>
          <div className={s.actions}>
            <Button disabled={saving} onClick={reject}>Reject</Button>
          </div>
        </section>}
      {data?.report && <Report report={data.report} />}
    </div>
  );
}

export default function ServerInvestigator({ seed, onSeedConsumed }: {
  seed?: InvestigationSeed;
  onSeedConsumed: () => void;
}) {
  const [launch] = useState(() => investigationLaunch.get());
  const [context, setContext] = useState(launch?.seed ?? seed);
  useEffect(() => { if (seed) onSeedConsumed(); }, [seed, onSeedConsumed]);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  const [previews, setPreviews] = useState(() => new Map<string, SessionPreview>());
  const onResult = useCallback((id: string, result: InvestigationResult) => {
    setPreviews(old => new Map(old).set(id, {
      title: result.question ?? result.report?.headline ?? '',
      status: result.approval ? 'Review' : 'Done',
    }));
    refresh();
  }, [refresh]);
  const dataset = useDataset();
  const datasetError = useDatasetLoadError();
  const [draft, setDraft] = useState(launch?.seed.question ?? seed?.question ?? '');
  const [selected, setSelected] = useState<Selection>();
  const [starting, setStarting] = useState(!!launch);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  // The click already submitted the question. Attach to the same promise
  // across StrictMode effects and never submit a seed on mount.
  const opened = useCallback((session: Selection, question: string) => {
    setPreviews(old => new Map(old).set(session.sessionId, { title: question, status: 'Running' }));
    setSelected(session);
    setContext(undefined);
    setDraft('');
    refresh();
  }, [refresh]);
  useEffect(() => {
    if (!launch) return;
    investigationLaunch.set(null);
    let active = true;
    void launch.result.then(result => {
      if (!active) return;
      setStarting(false);
      if ('session' in result) opened(result.session, launch.seed.question);
      else setError(result.error);
    });
    return () => { active = false; };
  }, [launch, opened]);

  function select(id?: string) {
    setError('');
    if (!id) { setDraft(''); setContext(undefined); }
    setSelected(id ? { sessionId: id } : undefined);
  }

  async function submit(question: string) {
    if (pending.current || selected || datasetError || !question.trim()) return;
    const controller = new AbortController();
    pending.current = controller;
    setStarting(true);
    setError('');
    try {
      const session = await startSession(dataset, question, controller.signal, context);
      if (controller.signal.aborted) return;
      opened(session, question);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not start a session.');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setStarting(false);
    }
  }

  return (
    <div className={s.layout}>
      <InvestigationsSidebar activeId={selected?.sessionId} previews={previews} disabled={starting}
        revision={revision} refresh={refresh} select={select} />
      <section className={s.main} aria-label="Server investigation">
        {selected ? <>
          <div className={s.row}>
            <h2>Server investigation</h2>
            <div className={s.startNew}><Button variant="secondary" size="sm" onClick={() => select()}>New investigation</Button></div>
          </div>
          <SessionReport key={selected.sessionId} selected={selected} onResult={onResult} />
        </> : (
          <div className={s.start}>
            <div className={s.eyebrow}>Server investigation</div>
            <h2>What changed in your services?</h2>
            <p>Ask the APM agent to compare recent activity with the preceding window.</p>
            <div className={s.row}>
              <Tag color="info">{'Dataset · ' + dataset}</Tag>
              <span className={s.muted}>{context?.earliest ? formatBound(context.earliest) + ' to ' + formatBound(context.latest ?? 'now') : 'Last 15 minutes unless you specify a time'}</span>
            </div>
            {datasetError && <StatusBanner kind="error">Could not load your dataset. Reload APM before sending a question.</StatusBanner>}
            <AgentPrompt
              layout="multiline"
              state="default"
              aria-label="Server investigation question"
              placeholder="Ask about a service, error or slow request…"
              value={draft}
              onChange={setDraft}
              disabled={starting || !!datasetError}
              onSubmit={submit}
            />
            <div className={s.muted}>
              Cribl retains this session. Up to six scoped Searches can run automatically. Keep secrets out of your question.
            </div>
            {starting && <div role="status">Starting a server session…</div>}
            {error && <StatusBanner kind="error">{error}</StatusBanner>}
            {draft.length > questionLimit && <div role="alert">Shorten your question to {questionLimit} characters.</div>}
            {!draft && !starting && !datasetError && <div className={s.suggestions}>
              {suggestions.map(question => <RecommendedAction key={question} onClick={() => setDraft(question)}>
                {question}
              </RecommendedAction>)}
            </div>}
          </div>
        )}
      </section>
    </div>
  );
}
