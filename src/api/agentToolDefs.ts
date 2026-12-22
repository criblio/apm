import { activeId } from './applicationScope.js';
import { derivedName, derivedSuffix } from './eventDataset.js';
/**
 * Tool definitions sent to the agent endpoint in the `tools` field
 * of each POST. Without these, the agent falls back to text-only
 * mode and will refuse to run searches ("I can't execute searches
 * against your otel dataset from this chat session").
 *
 * The definitions are extracted from the native /search/agent UI's
 * captured request (see docs/research/investigator-spike/). The
 * server validates against this schema, so the shape here must
 * match what it expects.
 *
 * We deliberately ship a MINIMAL set — only the tools we actually
 * handle client-side. The native UI sends ~14 tools including
 * integrations we don't want (Firehydrant, Jira, Bitbucket,
 * notebook editing). Sending fewer tools makes the investigation
 * more focused and lets the agent converge on run_search →
 * present_investigation_summary.
 */
import { runMetricsQueryDefinition, runSearchDefinition } from '@criblio/app-utils/agent-tool-defs';
import type { AgentToolDefinition } from './agent';

export const APM_TOOL_DEFINITIONS: AgentToolDefinition[] = [
  runSearchDefinition(),
  runMetricsQueryDefinition({
    metricsGuide:
      'Span-derived RED metrics (all prefixed criblapm_): ' +
      'criblapm_requests_total{svc,operation,outcome} — DELTA counter, read with sum_over_time (NOT rate/increase), e.g. sum(sum_over_time(criblapm_requests_total[15m])) by (svc); error rate is the outcome="error" slice over the total. ' +
      'criblapm_request_latency_ms{svc,quantile} and criblapm_op_latency_ms{svc,operation,quantile} — precomputed latency GAUGES in ms labelled quantile=p50|p95|p99, read with avg_over_time, e.g. avg(avg_over_time(criblapm_request_latency_ms{svc="frontend",quantile="p95"}[15m])). ' +
      'criblapm_edge_calls_total{parent,child,outcome} + criblapm_edge_latency_ms{parent,child,quantile} for service→service RPC edges; criblapm_messaging_total + criblapm_msg_latency_ms for messaging; criblapm_status_class_total{svc,status_class} for HTTP/gRPC status mix. ' +
      'For native runtime metrics, discover the exact name and service label with .catalog and .labels. Prometheus-normalized names and service_name are common. Use a dotted name only when discovery returns it.',
  }),
  {
    id: 'render_trace',
    description:
      'Display a trace waterfall. Omit times to use the window from the search that found this trace, or the last hour for an unknown ID. For a historical trace, pass both bounds around the event.',
    schema: {
      type: 'object',
      properties: {
        traceId: {
          type: 'string',
          description: 'The hexadecimal trace_id from the selected dataset.',
          minLength: 1,
        },
        earliest: { type: ['string', 'number'], description: 'Start of the trace window, relative or Unix time.' },
        latest: { type: ['string', 'number'], description: 'End of the trace window, relative or Unix time.' },
        description: {
          type: 'string',
          description:
            'A short (one sentence) description of why this trace is being shown — e.g. "Slowest payment Charge trace in the window" or "Representative failing checkout flow".',
          maxLength: 200,
        },
      },
      required: ['traceId', 'description'],
    },
  },
  {
    id: 'update_context',
    description: 'Update the context',
    schema: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: 'The key to update in the context.',
        },
        value: {
          type: ['string', 'number', 'boolean', 'object'],
          description: 'The value to update the key to.',
        },
      },
      required: ['key', 'value'],
    },
  },
  {
    id: 'present_investigation_summary',
    description:
      'Always use this tool for the final answer. Present structured findings and a conclusion, including limitations when the cause is uncertain or a trace could not be retrieved.',
    schema: {
      type: 'object',
      properties: {
        findings: {
          type: 'array',
          description:
            'Investigation findings grouped by evidence category. Each entry has a category name and detailed findings with specific metrics (counts, timestamps, error codes).',
          items: {
            type: 'object',
            properties: {
              category: {
                type: 'string',
                description:
                  'Descriptive evidence category name (e.g., "Error Scope", "Dependency Failure", "Affected Pod").',
              },
              details: {
                type: 'string',
                description:
                  'Markdown-formatted findings for this category. Include specific metrics, field values, counts, and timestamps.',
              },
            },
            required: ['category', 'details'],
          },
          minItems: 1,
        },
        conclusion: {
          type: 'string',
          description:
            'Root cause hypothesis or conclusion. 1-3 sentences explaining what happened and why the evidence supports it. If stuck/blocked, explain the blocker.',
        },
      },
      required: ['findings', 'conclusion'],
    },
  },
];

export function investigationTools() {
  if (!derivedSuffix()) return APM_TOOL_DEFINITIONS;
  return APM_TOOL_DEFINITIONS.map(tool => tool.id === 'run_metrics_query'
    ? { ...tool, description: activeId
      ? 'Run a PromQL call from the supplied service metric plan exactly as given. If the plan is missing, use run_search on the selected telemetry dataset. Native metric discovery is unavailable.'
      : tool.description.replace(/\bcriblapm_[a-z][a-z_]+\b/g, derivedName) }
    : tool);
}
