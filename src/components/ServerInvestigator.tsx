import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useNavigationType, useParams } from 'react-router-dom';
import { InvestigatorTranscript, type InvestigatorToolCallEntry, type InvestigatorTranscriptProps } from '@criblio/app-utils/investigator';
import { toolEntry } from '../api/serverEvidence';
import { loadServiceFollowUp } from '../api/serviceFollowUp';
import { getMetricsRead } from '../api/metricsRead';
import { freshInvestigation, interpretInvestigation, type InvestigationIntent } from '../api/investigationIntent';
import { AgentPrompt, Alert, Button, RecommendedAction, Tag } from '@capra/core';
import { useDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import {
  decideApproval, interruptAnswer, sendFollowUp, questionScope, questionLimit, startSession, verifyScope, waitForReport,
  type ActiveAnswer, type Approval, type InvestigationResult, type Selection, type ServerExchange, type ServerReport,
} from '../api/serverInvestigator';
import { investigationLaunch } from '../hooks/useInvestigate';
import { usePanelRead } from '../hooks/usePanelRead';
import StatusBanner from './StatusBanner';
import InvestigationsSidebar, { type SessionPreview } from './InvestigationsSidebar';
import InvestigationActions from './InvestigationActions';
import { investigationPath } from '../routes/paths';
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
      Partial investigation. {metrics > 0 && `Missing ${metrics} of ${gaps.metricCount} metrics results for the selected window and its baseline. `}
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

function Exchange({ exchange, renderToolCard }: { exchange: ServerExchange; renderToolCard: CardRenderer }) {
  const { question, earliest, latest, dataset, cards, report, reviewGaps, missingResults } = exchange;
  return <>
    {question && <div className={s.question}>
      <p>{question}</p>
      {earliest && latest && <span className={s.muted}>{dataset} · {formatBound(earliest)} to {formatBound(latest)}</span>}
    </div>}
    <InvestigatorTranscript entries={cards} renderToolCard={renderToolCard} />
    {reviewGaps && <MissingServiceEvidence gaps={reviewGaps} renderToolCard={renderToolCard} />}
    {!!missingResults && !reviewGaps && <Alert appearance="warning" layout="section">
      Partial investigation. The agent finished without a complete, displayable result for {missingResults === 1
        ? 'one query' : missingResults + ' queries'}. Missing evidence cannot establish service health.
    </Alert>}
    {exchange.interrupted && <div role="status" className={s.muted}>
      Answer stopped. Evidence collected so far may be incomplete.
    </div>}
    {report && <Report report={report} />}
  </>;
}

function SessionReport({ selected: selection, onNew, onRestart, onResult, onRunning, renderToolCard }: {
  renderToolCard: CardRenderer;
  selected: Selection;
  onNew: () => void;
  onRestart: (session: Selection, title: string) => void;
  onResult: (id: string, result: InvestigationResult) => void;
  onRunning: (id: string, title: string) => void;
}) {
  const [diagnostics, setDiagnostics] = useState('');
  const [participating, setParticipating] = useState(false);
  const selected = useMemo(() => ({ ...selection, onDiagnostics: setDiagnostics,
    reopen: participating ? undefined : selection.reopen }), [selection, participating]);
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [exchanges, setExchanges] = useState<ServerExchange[]>([]);
  const [searches, setSearches] = useState<NonNullable<Approval['search']>[]>([]);
  const pending = useRef<AbortController | null>(null);
  const [draft, setDraft] = useState('');
  const [queued, setQueued] = useState<{ question: string; deferred: boolean }>();
  const [sendError, setSendError] = useState('');
  const [choice, setChoice] = useState<{ target?: ActiveAnswer; replacement: string }>();
  const [clarify, setClarify] = useState('');
  const [delivery, setDelivery] = useState<'routing' | 'creating'>();
  const [stopWait, setStopWait] = useState<{ sending: boolean; leave: () => void }>();
  const confirmation = useRef<HTMLDivElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const [stopError, setStopError] = useState('');
  const waitingFor = useRef<string | undefined>(undefined);
  const reading = useRef(false);
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(false);
  useEffect(() => () => pending.current?.abort(), []);
  const load = useCallback(async (signal: AbortSignal) => {
    reading.current = true;
    try {
      const result = await waitForReport(selected, signal, search => setSearches(prev => [...prev, search]), turns => {
        if (waitingFor.current && turns.some(turn => turn.messageKey === waitingFor.current)) {
          waitingFor.current = undefined;
          setQueued(undefined);
        }
        // A fast follow-up may arrive before ARE publishes its first turn.
        // Keep observing until we have a specific answer to offer to stop.
        const target = turns.at(-1)?.active;
        if (target) setChoice(prev => prev && !prev.target ? { ...prev, target } : prev);
        // A stale snapshot during delivery must not erase earlier replies.
        setExchanges(previous => turns.length < previous.length ? previous : turns);
      }, () => !!waitingFor.current);
      if (!signal.aborted) {
        if (result.historyOnly) {
          waitingFor.current = undefined;
          setQueued(undefined);
          setChoice(undefined);
        }
        onResult(selected.sessionId, result);
      }
      return result;
    } finally {
      if (!signal.aborted) reading.current = false;
    }
  }, [selected, onResult]);
  // Suspend the approval loop before a stop. Only an explicit check
  // resumes it if the cancellation response was lost or ambiguous.
  const paused = !!choice?.target || !!stopWait || !!stopError;
  const { data, error, loading } = usePanelRead(paused ? null : load, revision);
  const active = loading && !queued && !saving && !sendError ? exchanges.at(-1)?.active : undefined;
  const approval = loading ? undefined : data?.approval;
  const scope = exchanges[0] ?? questionScope(selected.message);
  const { dataset, question } = scope;

  useLayoutEffect(() => {
    if (choice || clarify) confirmation.current?.focus({ preventScroll: true });
  }, [choice, clarify]);

  function keepWorking() {
    setChoice(undefined);
    requestAnimationFrame(() => stopButton.current?.focus({ preventScroll: true }));
  }

  useLayoutEffect(() => {
    if (feed.current && follow.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [exchanges, queued, loading]);

  function submit(value: string) {
    const replacement = value.trim();
    if (!replacement || replacement.length > questionLimit || data?.historyOnly || choice || clarify || saving || paused ||
        queued || approval || error || failure) return;
    if (loading) {
      setChoice({ target: active, replacement });
      return;
    }
    void send(replacement);
  }

  async function send(input: string, stop?: ActiveAnswer, override?: InvestigationIntent) {
    if (pending.current || waitingFor.current || data?.historyOnly || approval || error || failure || stopError ||
        !dataset || !question || (!stop && !input) || input.length > questionLimit) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setSendError('');
    setChoice(undefined);
    setClarify('');
    let stopped = false;
    let destination: 'new' | 'current' | undefined;
    let switched = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The host can be slow to settle a fetch even after abort. Release
    // this view independently and never let a late receipt send a draft.
    function leave() {
      if (pending.current !== controller || controller.signal.aborted) return;
      controller.abort();
      clearTimeout(timer);
      pending.current = null;
      setSaving(false);
      setStopWait(undefined);
      setDelivery(undefined);
      if (!stopped) {
        setStopError('Stopped waiting for Cribl. The answer may still be running.' + (input ? ' Your follow-up was not sent.' : ''));
      } else if (destination === 'new') {
        setStopError('The answer stopped. Check Recent sessions before retrying. A new investigation may have started.');
      } else if (destination === 'current') {
        setStopError('The answer stopped. Your follow-up may have arrived. Check this session before resending.');
      } else {
        setStopError('The answer stopped. Your follow-up was not sent.');
      }
    }
    try {
      if (stop) {
        setStopWait({ sending: false, leave });
        timer = setTimeout(leave, 15_000);
        await interruptAnswer(selected, stop, controller.signal);
        if (controller.signal.aborted) return;
        stopped = true;
        if (!input) return;
        clearTimeout(timer);
        setStopWait({ sending: true, leave });
      }
      let intent = override;
      if (!intent) {
        setDelivery('routing');
        if (!stop) await verifyScope(dataset, controller.signal);
        intent = await interpretInvestigation(input, scope.service, controller.signal);
        if (controller.signal.aborted) return;
        setDelivery(undefined);
      }
      if (intent.mode === 'clarify') {
        setClarify(input);
        return;
      }
      if (stop) timer = setTimeout(leave, 15_000);
      if (intent.mode !== 'continue') {
        // A different subject needs its own ARE history and query budget.
        // Never retry a lost creation receipt as a same-session follow-up.
        const seed = freshInvestigation(input, { ...scope, question }, intent);
        destination = 'new';
        setDelivery('creating');
        const session = await startSession(dataset, seed.question, controller.signal, seed);
        if (controller.signal.aborted) return;
        if (session.sessionId === selected.sessionId) throw new Error('Cribl returned the original session. Check Recent sessions.');
        switched = true;
        if (stopped) onResult(selected.sessionId, { question, interrupted: true });
        onRestart(session, seed.question);
        return;
      }
      destination = 'current';
      const sent = await sendFollowUp(selected.sessionId, dataset, input, controller.signal);
      if (controller.signal.aborted) return;
      follow.current = true;
      waitingFor.current = sent.messageKey;
      if (selected.reopen) setParticipating(true);
      setQueued({ question: sent.question, deferred: !stop && (!!choice?.target || loading) });
      setDraft('');
      onRunning(selected.sessionId, question);
      // Do not interrupt a poll or an in-flight decision to start another
      // reader. A stale idle snapshot cannot finish the queued question.
      if (!stop && !reading.current) setRevision(n => n + 1);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (stop && !stopped) {
        const reason = err instanceof Error ? err.message : 'Could not confirm the stop.';
        setStopError(reason + (input ? ' Your follow-up was not sent.' : ''));
      } else {
        setSendError(err instanceof Error ? err.message : 'Could not confirm your follow-up.');
      }
    } finally {
      clearTimeout(timer);
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted && !switched) {
        setDelivery(undefined);
        setSaving(false);
        if (stop) {
          setStopWait(undefined);
          setRevision(n => n + 1);
        }
      }
    }
  }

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
    <>
      <InvestigationActions sessionId={selected.sessionId} diagnostics={diagnostics} onNew={onNew} />
      <div className={s.reading} ref={feed} onScroll={event => {
        const el = event.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
      }}>
        {searches.length > 0 && <details className={s.searches}>
          <summary>{searches.length} {searches.length === 1 ? 'Search' : 'Searches'} approved automatically</summary>
          {searches.map((job, i) => <div key={i}>
            <strong>{job.dataset}</strong> · {formatBound(job.earliest)} to {formatBound(job.latest)}
            <pre>{job.query}</pre>
          </div>)}
        </details>}
        {exchanges.length ? exchanges.map(exchange => (
          <Exchange key={exchange.messageKey ?? 'original:1'} exchange={exchange} renderToolCard={renderToolCard} />
        )) : <Exchange exchange={{ ...scope, cards: [] }} renderToolCard={renderToolCard} />}
        {queued && <div className={s.question}><p>{queued.question}</p><span role="status" className={s.muted}>
          {queued.deferred ? 'Queued in this session' : 'Sent · Waiting for the agent'}
        </span></div>}
        {loading && selected.reopen && <div role="status">
          {exchanges.length ? 'Checking for new activity…' : 'Opening saved investigation…'}
        </div>}
        {loading && !selected.reopen && <div role="status" className={s.progress}>
          <strong>Investigating…</strong>
          <p>Scoped Searches run automatically while this session is open. Return from Recent sessions to resume.</p>
        </div>}
        {(error || failure) && <>
          <StatusBanner kind="error">{error || failure}</StatusBanner>
          <Button variant="secondary" onClick={() => { setFailure(''); setRevision(n => n + 1); }}>Check again</Button>
        </>}
        {!loading && !error && !failure && data?.pollingPaused && <div className={s.row}>
          <span role="status" className={s.muted}>No recent progress. Automatic updates paused. The agent may still be working.</span>
          <Button size="sm" onClick={() => setRevision(n => n + 1)}>Check again</Button>
        </div>}
        {!loading && !error && !failure && approval &&
          <section className={s.review} aria-label="Review request">
            {approval.search ? <>
              <h2>Waiting for Search</h2>
              <p>Opening a link leaves pending Searches on hold. Enable scoped Searches to continue this answer.</p>
            </> : <>
              <h2>Request outside the allowed scope</h2>
              <p>APM stopped because this request failed the Search checks. Reject it to let the agent continue without this action.</p>
            </>}
            <div className={s.actions}>
              {approval.search && <Button disabled={saving} onClick={() => setParticipating(true)}>Enable scoped Searches</Button>}
              <Button disabled={saving} onClick={reject}>Reject</Button>
            </div>
          </section>}
      </div>
      {data?.historyOnly ? <div className={s.composer}>
        <Alert appearance="warning" layout="section">
          Read-only history. {data.historyOnly} Automatic approvals are paused. Refresh or start a new investigation.
        </Alert>
        <div className={s.actions}>
          <Button size="sm" disabled={loading} onClick={() => setRevision(n => n + 1)}>Check session</Button>
        </div>
      </div> : dataset && question && <div className={s.composer}>
        {(sendError || stopError) && <div role="alert" className={s.row}>
          {stopError || sendError}
          <Button variant="secondary" size="sm" disabled={loading} onClick={() => {
            setStopError(''); setSendError(''); setRevision(n => n + 1);
          }}>Check session</Button>
        </div>}
        <AgentPrompt layout="inline" state="default" aria-label="Follow up in this investigation"
          value={draft} onChange={setDraft} onSubmit={submit}
          disabled={saving || paused || !!choice || !!clarify || !!approval || !!error || !!failure || !!queued}
          placeholder={loading ? 'Add context or redirect the investigation…' : 'Ask a follow-up about this investigation…'} />
        {clarify ? <div role="dialog" aria-label="Choose investigation scope" ref={confirmation} tabIndex={-1}
          className={s.review} onKeyDown={event => { if (event.key === 'Escape') setClarify(''); }}>
          <strong>Use this conversation or start fresh?</strong>
          <p>A fresh investigation keeps the dataset and selected time range. The earlier conversation stays in Recent sessions.</p>
          <div className={s.actions}>
            <Button size="sm" onClick={() => setClarify('')}>Keep editing</Button>
            <Button size="sm" onClick={() => send(clarify, undefined, { mode: 'continue' })}>Continue here</Button>
            <Button size="sm" onClick={() => send(clarify, undefined, { mode: 'new_question' })}>Start fresh</Button>
          </div>
        </div> : delivery ? <div className={s.row}>
          <span role="status" className={s.muted}>
            {delivery === 'routing' ? 'Checking whether this is a new investigation…' : 'Starting a fresh investigation…'}
          </span>
          {stopWait && <Button size="sm" onClick={stopWait.leave}>Stop waiting</Button>}
        </div> : stopWait ? <div className={s.row}>
          <span role="status" className={s.muted}>
            {stopWait.sending ? 'Answer stopped. Sending your follow-up…' : 'Waiting for Cribl to confirm the stop…'}
          </span>
          <Button size="sm" onClick={stopWait.leave}>Stop waiting</Button>
        </div> : !choice && !stopError && <div className={s.row}>
          <span className={s.muted}>{draft.length > questionLimit ? 'Shorten your question to 2,000 characters.'
            : approval ? 'Resolve the pending request before sending another message.'
            : queued?.deferred ? 'The agent may finish its current answer before addressing your message.'
            : queued ? 'Your message was accepted. Waiting for it to appear in this session.'
            : loading ? 'Press Enter or click Send to choose whether to interrupt the agent.'
            : 'Copilot checks for a change of subject. New investigations start fresh · ' + dataset}</span>
          {!loading && !saving && !queued && !approval && !error && !failure && draft.trim() &&
            <Button size="sm" variant="tertiary" disabled={draft.trim().length > questionLimit}
              onClick={() => setClarify(draft.trim())}>Choose scope</Button>}
          {active && <Button ref={stopButton} size="sm" variant="secondary" disabled={draft.trim().length > questionLimit}
            onClick={() => setChoice({ target: active, replacement: draft.trim() })}>
            {draft.trim() ? 'Stop and send' : 'Stop answer'}
          </Button>}
        </div>}
        {choice && <div role="dialog" aria-label={choice.replacement ? 'Send follow-up' : 'Stop the current answer?'}
          ref={confirmation} tabIndex={-1}
          className={s.review} onKeyDown={event => { if (event.key === 'Escape') keepWorking(); }}>
          <div className={s.stopDetails}>
            {choice.target ? <>
              <strong>{choice.replacement ? 'Let the agent finish or redirect it now?' : 'Stop the current answer?'}</strong>
              <p>Current question · {choice.target.question}</p>
              {choice.replacement && <p>Your message · {choice.replacement}</p>}
              <p className={s.muted}>{choice.replacement && 'Queue stays here. Copilot starts new subjects fresh on Stop and send. '}Stopping may discard work. Submitted searches can keep running.</p>
            </> : <p role="status">{loading
              ? 'You can queue now. Stop and send becomes available when Cribl identifies the active answer.'
              : 'The session changed. Check the latest answer before sending.'}</p>}
          </div>
          <div className={s.actions}>
            <Button size="sm" onClick={keepWorking}>{choice.replacement ? 'Keep editing' : 'Keep working'}</Button>
            {choice.replacement && (choice.target || loading) &&
              <Button size="sm" onClick={() => send(choice.replacement, undefined, { mode: 'continue' })}>Queue message</Button>}
            {(choice.target || loading) && <Button size="sm" variant="primary" disabled={!choice.target}
              onClick={() => { if (choice.target) void send(choice.replacement, choice.target); }}>
              {choice.replacement ? 'Stop and send' : 'Stop answer'}
            </Button>}
          </div>
        </div>}
      </div>}
    </>
  );
}

export default function ServerInvestigator({ seed, onSeedConsumed, renderToolCard }: {
  renderToolCard: CardRenderer;
  seed?: InvestigationSeed;
  onSeedConsumed: () => void;
}) {
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const navigation = useNavigationType();
  const [launch, setLaunch] = useState(() => sessionId ? null : investigationLaunch.get());
  const [context, setContext] = useState(launch?.seed ?? seed);
  useEffect(() => { if (seed) onSeedConsumed(); }, [seed, onSeedConsumed]);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  const [previews, setPreviews] = useState(() => new Map<string, SessionPreview>());
  const onResult = useCallback((id: string, result: InvestigationResult) => {
    setPreviews(old => new Map(old).set(id, {
      title: result.question ?? result.report?.headline ?? '',
      status: result.historyOnly || result.pollingPaused ? 'Partial' : result.interrupted ? 'Stopped' : result.approval ? 'Review'
        : result.missingResults || result.reviewGaps ? 'Partial' : 'Done',
    }));
    refresh();
  }, [refresh]);
  const onRunning = useCallback((id: string, title: string) => {
    setPreviews(old => new Map(old).set(id, { title, status: 'Running' }));
  }, []);
  const dataset = useDataset();
  const datasetError = useDatasetLoadError();
  const [draft, setDraft] = useState(launch?.seed.question ?? seed?.question ?? '');
  // Only an explicit send or picker action enables automatic approvals.
  // A bookmark and Back/Forward can observe, without prompts in history.
  const [interactive, setInteractive] = useState<Selection>();
  const selected = useMemo<Selection | undefined>(() => {
    if (!sessionId) return;
    return navigation !== 'POP' && interactive?.sessionId === sessionId
      ? interactive : { sessionId, reopen: 'link' };
  }, [sessionId, navigation, interactive]);
  const [starting, setStarting] = useState(!!launch);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  // The click already submitted the question. Attach to the same promise
  // across StrictMode effects and never submit a seed on mount.
  const opened = useCallback((session: Selection, question: string) => {
    onRunning(session.sessionId, question);
    startTransition(() => {
      setInteractive(session);
      navigate(investigationPath(session.sessionId), { replace: !sessionId });
    });
    setContext(undefined);
    setDraft('');
    refresh();
  }, [refresh, onRunning, navigate, sessionId]);
  useEffect(() => {
    if (!launch) return;
    investigationLaunch.set(null);
    let active = true;
    void launch.result.then(result => {
      if (!active) return;
      setLaunch(null);
      setStarting(false);
      if ('session' in result) opened(result.session, launch.seed.question);
      else setError(result.error);
    });
    return () => { active = false; };
  }, [launch, opened]);

  function select(id?: string) {
    setError('');
    if (!id) { setDraft(''); setContext(undefined); }
    // Commit the view and route together so leaving a transcript never
    // starts a second reader for the outgoing session.
    startTransition(() => {
      setInteractive(id ? { sessionId: id, reopen: 'picker' } : undefined);
      navigate(investigationPath(id), { replace: id === sessionId });
    });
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
      <section className={s.main} data-conversation={!!selected} aria-label="Server investigation">
        {selected ? <SessionReport key={selected.sessionId} selected={selected} onNew={() => select()}
          onRestart={opened} onResult={onResult} onRunning={onRunning} renderToolCard={renderToolCard} /> : (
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
