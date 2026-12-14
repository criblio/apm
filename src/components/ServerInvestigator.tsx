import { useCallback, useEffect, useRef, useState } from 'react';
import { AgentPrompt, Button, RecommendedAction, Tag } from '@capra/core';
import { useDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import {
  listSessions, questionLimit, startSession, waitForReport, type Selection, type ServerReport,
} from '../api/serverInvestigator';
import { usePanelRead } from '../hooks/usePanelRead';
import StatusBanner from './StatusBanner';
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

function SessionReport({ selected, onComplete }: { selected: Selection; onComplete: () => void }) {
  const [revision, setRevision] = useState(0);
  const load = useCallback(async (signal: AbortSignal) => {
    const result = await waitForReport(selected, signal);
    if (!signal.aborted) onComplete();
    return result;
  }, [selected, onComplete]);
  const { data, error, loading } = usePanelRead(load, revision);
  return (
    <div className={s.reading}>
      {loading && <div role="status" className={s.progress}>
        <strong>Waiting for the server report…</strong>
        <p>You can leave this page and reopen the run from Recent sessions.</p>
      </div>}
      {error && <>
        <StatusBanner kind="error">{error}</StatusBanner>
        <Button variant="secondary" onClick={() => setRevision(n => n + 1)}>Check again</Button>
      </>}
      {data && <>
        {data.question && <p className={s.muted}>{data.dataset && <strong>{data.dataset} · </strong>}{data.question}</p>}
        <Report report={data.report} />
      </>}
    </div>
  );
}

export default function ServerInvestigator() {
  const dataset = useDataset();
  const datasetError = useDatasetLoadError();
  const [draft, setDraft] = useState('');
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  const history = usePanelRead(listSessions, revision);
  const [selected, setSelected] = useState<Selection>();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function submit(question: string) {
    if (pending.current || selected || datasetError || !question.trim()) return;
    const controller = new AbortController();
    pending.current = controller;
    setStarting(true);
    setError('');
    try {
      const session = await startSession(dataset, question, controller.signal);
      if (controller.signal.aborted) return;
      setSelected(session);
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
      <section className={s.main} aria-label="Server investigation">
        {selected ? <>
          <div className={s.row}>
            <h2>Server investigation</h2>
            <Button variant="secondary" size="sm" onClick={() => setSelected(undefined)}>New investigation</Button>
          </div>
          <SessionReport key={selected.sessionId} selected={selected} onComplete={refresh} />
        </> : (
          <div className={s.start}>
            <div className={s.eyebrow}>Server investigation</div>
            <h2>What changed in your services?</h2>
            <p>Ask the APM agent to compare recent activity with the preceding window.</p>
            <div className={s.row}>
              <Tag color="info">{'Dataset · ' + dataset}</Tag>
              <span className={s.muted}>Last 15 minutes unless you specify a time</span>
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
              Sending starts a retained Cribl session and can run up to six Search jobs. Keep secrets out of your question.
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
      <aside className={s.history}>
        <div className={s.row}>
          <h3>Recent sessions</h3>
          <Button variant="tertiary" size="sm" onClick={refresh} disabled={history.loading}>Refresh</Button>
        </div>
        {history.loading && <span role="status">Loading sessions…</span>}
        {history.error && <StatusBanner kind="error">{history.error}{history.data && ' Showing the last successful list.'}</StatusBanner>}
        {!history.error && history.data?.length === 0 && <p>No server investigations yet.</p>}
        {history.data?.map(run => (
          <button
            type="button"
            key={run.sessionId}
            className={s.session}
            aria-pressed={selected?.sessionId === run.sessionId}
            disabled={starting}
            onClick={() => { setError(''); setSelected({ sessionId: run.sessionId }); }}
          >
            <time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleString()}</time>
            <span>{run.state}</span>
          </button>
        ))}
      </aside>
    </div>
  );
}
