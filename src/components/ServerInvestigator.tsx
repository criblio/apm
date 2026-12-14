import { useCallback, useEffect, useRef, useState } from 'react';
import { AgentPrompt, Button, RecommendedAction, Tag } from '@capra/core';
import { useDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import {
  decideApproval, type InvestigationResult, questionLimit, startSession, waitForReport, type Selection, type ServerReport,
} from '../api/serverInvestigator';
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

function SessionReport({ selected, onResult }: {
  selected: Selection;
  onResult: (id: string, result: InvestigationResult) => void;
}) {
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const load = useCallback(async (signal: AbortSignal) => {
    const result = await waitForReport(selected, signal);
    if (!signal.aborted) onResult(selected.sessionId, result);
    return result;
  }, [selected, onResult]);
  const { data, error, loading } = usePanelRead(load, revision);
  const approval = data?.approval;
  const search = approval?.search;

  async function decide(decision: 'approve' | 'reject') {
    if (!approval || pending.current || loading || error || failure) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setNotice('');
    try {
      await decideApproval(selected, approval, decision, controller.signal);
      if (controller.signal.aborted) return;
      setNotice(decision === 'approve' ? 'Search approved.' : 'Request rejected.');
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
      {data?.question && <p className={s.question}><strong>{data.dataset}</strong> · {data.question}</p>}
      {notice && <span role="status" className={s.muted}>{notice}</span>}
      {loading && <div role="status" className={s.progress}>
        <strong>Waiting for the server report…</strong>
        <p>You can leave and return from Recent sessions. The agent pauses when a Search needs your approval.</p>
      </div>}
      {(error || failure) && <>
        <StatusBanner kind="error">{error || failure}</StatusBanner>
        <Button variant="secondary" onClick={() => { setFailure(''); setRevision(n => n + 1); }}>Check again</Button>
      </>}
      {!loading && !error && !failure && approval &&
        <section className={s.review} aria-label="Review request">
          {search ? <>
            <h2>Approve this Search?</h2>
            <p>Run one Search job on <strong>{search.dataset}</strong> from <strong>{search.earliest}</strong> to <strong>{search.latest}</strong>.
              Cribl will send the results to the agent for this investigation.</p>
            <pre>{search.query}</pre>
          </> : <>
            <h2>Request outside the allowed scope</h2>
            <p>APM can approve only a single bounded Search on the selected dataset. Reject this action to let the agent continue without it.</p>
          </>}
          <div className={s.actions}>
            <Button disabled={saving} onClick={() => decide('reject')}>Reject</Button>
            {search && <Button variant="primary" disabled={saving} onClick={() => decide('approve')}>Approve once</Button>}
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
  const [context, setContext] = useState(seed);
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
  const [draft, setDraft] = useState(seed?.question ?? '');
  const [selected, setSelected] = useState<Selection>();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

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
      setPreviews(old => new Map(old).set(session.sessionId, { title: question, status: 'Running' }));
      setSelected(session);
      setContext(undefined);
      setDraft('');
      refresh();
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
              <span className={s.muted}>{context?.earliest ? context.earliest + ' to ' + (context.latest ?? 'now') : 'Last 15 minutes unless you specify a time'}</span>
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
              Cribl keeps this session. Review each Search before it runs. Keep secrets out of your question.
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
