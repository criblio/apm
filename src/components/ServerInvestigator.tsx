import { useCallback, useEffect, useRef, useState } from 'react';
import { InvestigatorTranscript, type InvestigatorToolCallEntry, type InvestigatorTranscriptProps } from '@criblio/app-utils/investigator';
import { toolEntry } from '../api/serverEvidence';
import { loadServiceFollowUp } from '../api/serviceFollowUp';
import { getMetricsRead } from '../api/metricsRead';
import { AgentPrompt, Alert, Button, RecommendedAction, Tag } from '@capra/core';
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
  const findings = report.evidence.map(item => ({ category: item.source + ' · ' + item.window, details: item.finding }));
  if (!findings.length) findings.push({ category: 'Evidence', details: 'No supporting evidence was returned.' });
  for (const [category, values] of [['Gaps', report.gaps], ['Next steps', report.nextSteps]] as const) {
    if (values.length) findings.push({ category, details: values.map(value => '- ' + value).join('\n') });
  }
  return (
    <article className={s.report}>
      <div className={s.row}>
        <h2>{report.headline}</h2>
        <Tag color="info">{'Confidence · ' + report.confidence}</Tag>
      </div>
      <InvestigatorTranscript entries={[toolEntry('summary', 'present_investigation_summary', {
        kind: 'summary', findings, conclusion: report.conclusion,
      })]} />
    </article>
  );
}

type CardRenderer = InvestigatorTranscriptProps['renderToolCard'];

function MissingServiceEvidence({ gaps, renderToolCard }: {
  gaps: NonNullable<InvestigationResult['reviewGaps']>;
  renderToolCard: CardRenderer;
}) {
  const [cards, setCards] = useState<InvestigatorToolCallEntry[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'finished'>('idle');
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const metrics = gaps.missingMetrics.length;
  const canRead = getMetricsRead() && metrics > 0;
  const reads = [canRead && `${metrics} metrics read${metrics === 1 ? '' : 's'}`,
    gaps.missingTrace && 'up to two scoped Search jobs'].filter(Boolean).join(' and ');
  async function load() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setStatus('loading');
    try {
      await loadServiceFollowUp(gaps, controller.signal, card => setCards(prev => [...prev, card]));
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not retrieve evidence.');
    } finally {
      if (!controller.signal.aborted) setStatus('finished');
    }
  }
  return <>
    <Alert appearance="warning" layout="section">
      Partial investigation. {metrics > 0 && `Missing ${metrics} of 6 metrics results for the selected window and its baseline. `}
      {gaps.missingTrace && 'The agent did not return an application request waterfall.'}
    </Alert>
    {gaps.canLoad && reads && status === 'idle' && <div className={s.row}>
      <span className={s.muted}>Check the original window in APM with {reads}. The saved report stays unchanged.</span>
      <Button variant="secondary" size="sm" onClick={load}>Load missing evidence</Button>
    </div>}
    {status !== 'idle' && <strong>APM follow-up · separate from the saved report</strong>}
    {cards.length > 0 && <InvestigatorTranscript entries={cards} renderToolCard={renderToolCard} />}
    {status === 'loading' && <div role="status">Loading missing evidence…</div>}
    {error && <StatusBanner kind="error">{error}</StatusBanner>}
  </>;
}

function formatBound(bound: string) {
  return /^\d{10}$/.test(bound) ? new Date(Number(bound) * 1000).toLocaleString() : bound;
}

function SessionReport({ selected, onResult, renderToolCard }: {
  renderToolCard: CardRenderer;
  selected: Selection;
  onResult: (id: string, result: InvestigationResult) => void;
}) {
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [entries, setEntries] = useState<InvestigatorToolCallEntry[]>([]);
  const [searches, setSearches] = useState<NonNullable<Approval['search']>[]>([]);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const load = useCallback(async (signal: AbortSignal) => {
    const result = await waitForReport(selected, signal, search => setSearches(prev => [...prev, search]), setEntries);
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
      <InvestigatorTranscript entries={entries} renderToolCard={renderToolCard} />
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
      {data?.reviewGaps && <MissingServiceEvidence gaps={data.reviewGaps} renderToolCard={renderToolCard} />}
      {!!data?.missingResults && !data.reviewGaps && <Alert appearance="warning" layout="section">
        Partial investigation. The agent finished without a complete, displayable result for {data.missingResults === 1
          ? 'one query' : data.missingResults + ' queries'}. Missing evidence cannot establish service health.
      </Alert>}
      {data?.report && <Report report={data.report} />}
    </div>
  );
}

export default function ServerInvestigator({ seed, onSeedConsumed, renderToolCard }: {
  renderToolCard: CardRenderer;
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
      status: result.approval ? 'Review' : result.missingResults || result.reviewGaps ? 'Partial' : 'Done',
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
          <SessionReport key={selected.sessionId} selected={selected} onResult={onResult} renderToolCard={renderToolCard} />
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
              Cribl retains this session. Metrics and up to six scoped KQL jobs can run automatically. Keep secrets out of your question.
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
