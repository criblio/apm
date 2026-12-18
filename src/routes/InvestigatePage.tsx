/**
 * Investigate — embedded Copilot Investigator chat UI.
 *
 * The chat shell (transcript, streaming markdown, approvals,
 * composer, PNG export, stop/new controls) lives in
 * @criblio/app-utils/investigator. This page owns what's APM about
 * an investigation:
 *
 *   - the seed handed over via router state from "Investigate"
 *     buttons elsewhere in the app (cleared on consumption so a
 *     reload doesn't re-fire),
 *   - seed enrichment (time-window tightening from the prompt +
 *     preflight anomaly signals),
 *   - the context preamble / tool surface (agentContext,
 *     agentToolDefs, agentTools),
 *   - the render_trace result card, drawn with APM's SpanTree
 *     waterfall.
 */
import { useCallback, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Alert, Breadcrumb, Breadcrumbs, PageHeader, ToggleButtonGroup } from '@capra/core';
import {
  InvestigatorChat,
} from '@criblio/app-utils/investigator';
import MetricsToolCard from '@criblio/app-utils/investigator/metrics-tool-card';
import { getCurrentDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import { useStore } from '@criblio/app-utils/store';
import { areInvestigations } from '../api/appSettings';
import { useServerInvestigations } from '../hooks/useServerInvestigations';
// Side effect: pins the analytics surface tag ('criblApmInvestigation')
// before the shell runs its first loop.
import '../api/agent';
import {
  buildAgentContext,
  buildSeedPrompt,
  serviceReviewPlan,
  tightenEarliestFromPrompt,
  type InvestigationSeed,
} from '../api/agentContext';
import { runPreflight, formatPreflightSignals } from '../api/agentPreflight';
import { APM_TOOL_DEFINITIONS } from '../api/agentToolDefs';
import {
  executeToolCall,
  requiresApproval,
  type MetricsQueryUi,
  type RenderTraceUi,
  type RunSearchUi,
  type ToolResultUi,
} from '../api/agentTools';
import SearchEvidenceCard from '../components/SearchEvidenceCard';
import SpanTree from '../components/SpanTree';
import ServerInvestigator from '../components/ServerInvestigator';
import { summarizeTrace, toJaegerTraces } from '../api/transform';
import { traceEvidence } from '../api/serverEvidence';
import s from './InvestigatePage.module.css';

const EMPTY_SUGGESTIONS: string[] = [
  'Which services have elevated error rates right now?',
  'Compare p95 latency by service over the last hour',
  'Find traces slower than 5 seconds in the last 15 minutes',
  'Show recent errors from the checkout service',
];

function buildContext() {
  return buildAgentContext(getCurrentDataset());
}

// Enrich a seed before building the prompt:
//
//  1. For questions without explicit scope, when the user phrased the
//     question with "in the last N minutes" / "right now", honor
//     that instead of inheriting the seed's default. Without this,
//     a fresh investigation against a 15m default window pulls in
//     stale errors from prior tests (the bleed-over class of
//     misattribution we documented in the 2026-04-12 eval).
//
//  2. **Preflight signals**: run the silent-service / rate-drop /
//     error-spike preflight against the (possibly tightened)
//     range and merge results into knownSignals so the agent
//     starts with our anomaly summary instead of having to
//     discover it.
//
//  Both steps are best-effort. A failure in either should not
//  block the investigation — we just ship the seed as-is.
async function enrichSeed(seed: InvestigationSeed): Promise<InvestigationSeed> {
  let next: InvestigationSeed = seed;
  const tightened = seed.earliest || seed.latest ? null : tightenEarliestFromPrompt(seed.question);
  if (tightened) {
    next = { ...next, earliest: tightened, latest: 'now' };
  }
  // The fleet preflight adds four or eight unscoped metrics reads and
  // recent deploys unrelated to a historical window. Keep supplied
  // signals and let the common service plan drive the investigation.
  if (serviceReviewPlan(next)) return next;
  try {
    const earliest = next.earliest ?? '-15m';
    const latest = next.latest ?? 'now';
    const preflight = await runPreflight(earliest, latest);
    const lines = formatPreflightSignals(preflight);
    const merged: string[] = [...(next.knownSignals ?? []), ...lines];
    next = { ...next, knownSignals: merged };
  } catch {
    /* swallow — caller still gets the time-tightened seed */
  }
  return next;
}

function renderApmToolCard(
  ui: ToolResultUi,
) {
  if (ui.kind === 'trace') return <TraceCard ui={ui as RenderTraceUi} />;
  if (ui.kind === 'metrics') return <MetricsToolCard ui={ui as MetricsQueryUi} />;
  const path = traceEvidence(ui);
  if (path) {
    const traces = toJaegerTraces(path.spans);
    if (traces.length === 1 && traces[0].spans.length > 0) {
      if (path.related || path.capped) traces[0].warnings = [
        ...(traces[0].warnings ?? []),
        ...(path.related ? [`${path.related} related record${path.related === 1 ? '' : 's'} without span timings omitted.`] : []),
        ...(path.capped ? [`Reached the ${path.limit}-row limit. This trace may be incomplete.`] : []),
      ];
      return <TraceCard ui={{
        kind: 'trace',
        traceId: traces[0].traceID,
        description: path.description ?? 'Representative trace',
        trace: traces[0],
      }} />;
    }
  }
  if (ui.kind === 'search' && !ui.error && Array.isArray(ui.rows) && ui.rows.length &&
      (ui.description === 'Search evidence' || ui.description === 'Request path' ||
       ui.rows.some(row => row._time != null || row.duration_ms != null))) {
    return <SearchEvidenceCard ui={ui as RunSearchUi} />;
  }
  return null;
}

interface LocationState {
  seed?: InvestigationSeed;
  openingPrompt?: string;
}

export default function InvestigatePage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { sessionId } = useParams();
  const provider = useServerInvestigations();
  const state = location.state as LocationState | null;
  const seed = sessionId ? undefined : state?.seed;
  const enabled = useStore(areInvestigations);
  const failed = useDatasetLoadError();
  const [copilot, setCopilot] = useState(false);
  const server = enabled === true && (!copilot || !!sessionId);
  // Clear the seed from location state once the shell consumes it
  // so a reload doesn't re-fire the same investigation.
  const handleSeedConsumed = useCallback(() => {
    navigate(location.pathname, { replace: true, state: {} });
  }, [navigate, location.pathname]);

  if (enabled === null && !failed) return <div role="status">Loading investigation settings…</div>;
  if (provider) {
    const View = provider.View;
    return <View seed={seed} onSeedConsumed={handleSeedConsumed}
      investigationId={new URLSearchParams(location.search).get('investigation')} />;
  }

  return (
    <div className={s.workspace}>
      <PageHeader
        breadcrumbs={<Breadcrumbs><Breadcrumb>Investigations</Breadcrumb></Breadcrumbs>}
        actions={enabled &&
          <ToggleButtonGroup
            aria-label="Investigation mode"
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={new Set([server ? 'server' : 'copilot'])}
            onSelectionChange={keys => {
              const browser = [...keys][0] === 'copilot';
              if (browser && sessionId) navigate('/investigate', { replace: true });
              setCopilot(browser);
            }}
            items={[{ key: 'copilot', text: 'Copilot' }, { key: 'server', text: 'Server' }]}
          />
        }
      />
      {sessionId && !enabled && <Alert appearance="warning" layout="section">
        This link needs server investigations. Check APM Configuration and reload the link.
      </Alert>}
      {server && <ServerInvestigator renderToolCard={renderApmToolCard} seed={seed} onSeedConsumed={handleSeedConsumed} />}
      <div hidden={server} className={s.browser}>
        <InvestigatorChat<InvestigationSeed>
          seed={enabled || failed ? undefined : seed}
          title="Copilot Investigation"
          subtitle="AI-assisted root-cause analysis on Cribl APM data"
          emptyStateTitle="Cribl APM Copilot"
          emptyStateHint="Ask a question about your services, traces, logs, or metrics — or start from one of these:"
          emptyStateSuggestions={EMPTY_SUGGESTIONS}
          buildSeedPrompt={buildSeedPrompt}
          enrichSeed={enrichSeed}
          toolDefinitions={APM_TOOL_DEFINITIONS}
          buildContext={buildContext}
          executeToolCall={executeToolCall}
          requiresApproval={requiresApproval}
          renderToolCard={renderApmToolCard}
          onSeedConsumed={handleSeedConsumed}
        />
      </div>
    </div>
  );
}

function TraceCard({ ui }: { ui: RenderTraceUi }) {
  // Keep the selected-span state local to this card so each rendered
  // trace has its own independent selection.
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);
  const traceId = ui.traceId || '(unknown)';
  const description = ui.description || 'Render trace';

  return (
    <div className={s.toolCall}>
      <div className={s.toolCallHeader}>
        <div>
          <div className={s.toolCallDescription}>
            🧵 Trace: {description}
          </div>
          <div className={s.toolCallMeta}>
            {traceId}
            {ui.trace && (() => {
              const summary = summarizeTrace(ui.trace);
              const durMs = (summary.duration / 1000).toFixed(1);
              return ` · ${summary.spanCount} spans · ${durMs}ms · ${summary.errorCount} error${summary.errorCount === 1 ? '' : 's'}`;
            })()}
          </div>
          {ui.trace?.warnings?.length ? <div className={s.toolCallMeta}>{ui.trace.warnings.join(' ')}</div> : null}
        </div>
      </div>
      {ui.error && <div className={s.toolResultError}>{ui.error}</div>}
      {ui.trace && (
        <div className={s.traceTreeWrap}>
          <SpanTree
            trace={ui.trace}
            selectedSpanId={selectedSpanId}
            onSelect={setSelectedSpanId}
          />
        </div>
      )}
    </div>
  );
}
