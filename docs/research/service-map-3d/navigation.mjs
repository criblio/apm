import { parseAgentFrame } from '../../../src/api/agent.ts';
import { byId, defaultInstance, names, entities } from './fixture.mjs';

// Navigation is an allowlist. The caller owns layout, evidence and prose.
// No query, URL, markup, transforms, custom code or tool chains from the model.
export const navigationTool = {
  id: 'navigate_map',
  description:
    'Choose one existing map target. Use callers for upstream impact or placement for processes and host for co-resident processes.',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['view', 'target'],
    properties: {
      view: { type: 'string', enum: ['services', 'callers', 'placement', 'host'] },
      target: { type: 'string', enum: names },
      instance: { type: 'integer', minimum: 0 },
    },
  },
};
export function validate(command) {
  if (
    command?.name !== navigationTool.id ||
    typeof command.arguments !== 'string' ||
    command.arguments.length > 512
  )
    return;
  let args;
  try {
    args = JSON.parse(command.arguments);
  } catch {
    return;
  }
  if (
    !args ||
    !byId.has(args.target) ||
    Object.keys(args).some((k) => !['target', 'view', 'instance'].includes(k))
  )
    return;
  if (!navigationTool.schema.properties.view.enum.includes(args.view)) return;
  const detail = ['placement', 'host'].includes(args.view);
  if (detail && byId.get(args.target).peer) return;
  if (
    'instance' in args &&
    (!detail || !Number.isInteger(args.instance) || !byId.get(args.target).instances[args.instance])
  )
    return;
  return { id: args.target, mode: args.view, index: args.instance ?? defaultInstance(args.target) };
}

// The offline fixture uses a small phrase matcher to exercise the exact
// tool contract. It never contacts Copilot or the demo.
function sampleIntent(text, current, selectedInstance) {
  const q = text.toLowerCase();
  const words = q.split(/[^a-z0-9-]+/);
  const matches = names.filter((n) => words.includes(n));
  if (matches.length > 1 || /\b(delete|run|deploy|restart|disable|enable)\b/.test(q)) return;
  // An exact host match can have several services. Keep the selected
  // service if present, otherwise open its busiest resident process.
  const at = words.filter((word) => /-\d+$/.test(word));
  if (at.length) {
    if (at.length !== 1) return;
    const options = entities
      .flatMap((e) => e.instances.map((r, instance) => ({ r, target: e.id, instance })))
      .filter((t) => [t.r.host, t.r.id].includes(at[0]) && (!matches.length || matches[0] === t.target));
    const choice = options.find((t) => t.target === current) || options.sort((a, b) => b.r.cpu - a.r.cpu)[0];
    if (!choice) return;
    return {
      name: navigationTool.id,
      arguments: JSON.stringify({
        target: choice.target,
        view: at[0] === choice.r.host ? 'host' : 'placement',
        instance: choice.instance,
      }),
    };
  }
  let target = matches[0] || current;
  const host = /\b(hosts?|workers?|replicas?|instances?|cpu|process(es)?|placement)\b/.test(q);
  const upstream = /\b(callers?|impact|upstream|path|calls|affected)\b/.test(q);
  const change = /\b(slow(est)?|latency|changed|errors?|hot(test)?|busy)\b/.test(q);
  if (!matches.length && !upstream && !change && !host) return;
  if (!matches.length && change) {
    if (host) {
      const busiest = entities
        .flatMap((e) => e.instances.map((r, instance) => ({ r, target: e.id, instance })))
        .sort((a, b) => b.r.hostCPU - a.r.hostCPU || b.r.cpu - a.r.cpu)[0];
      return {
        name: navigationTool.id,
        arguments: JSON.stringify({ target: busiest.target, view: 'host', instance: busiest.instance }),
      };
    }
    const score = (e) => (/error/.test(q) ? e.error - e.baseline : e.p95 - e.prior);
    target = entities.reduce((a, b) => (score(a) > score(b) ? a : b)).id;
  }
  const view = /\b(shares?|residents?|co-located|neighbors?)\b/.test(q)
    ? 'host'
    : host
      ? 'placement'
      : upstream
        ? 'callers'
        : 'services';
  const instance =
    target === current && (view === 'host' || view === 'placement') ? selectedInstance : undefined;
  return { name: navigationTool.id, arguments: JSON.stringify({ target, view, instance }) };
}

// Simulate a single assistant tool frame and reuse Investigator's actual
// NDJSON parser. The browser build has no live transport, keys or host access.
export async function* sampleAgent(request) {
  const { question, selected, selectedInstance } = JSON.parse(request.messages[0].content);
  const fn = sampleIntent(question, selected, selectedInstance);
  if (fn)
    yield parseAgentFrame(
      JSON.stringify({
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'sample', function: fn }],
      }),
    );
}

// Injectable transport matches src/api/agent.ts streamAgent. Exercise this
// with recorded-shape synthetic frames, never send fixture data to an API.
export async function navigateWithAgent(streamAgent, text, current, signal, selectedInstance) {
  if (signal.aborted || !byId.has(current) || !text.trim() || text.length > 500) return;
  const req = {
    // The offline demo can run at a private HTTP origin without randomUUID.
    sessionId:
      crypto.randomUUID?.() ??
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''),
    stream: true,
    context: {},
    tools: [navigationTool],
    messages: [
      {
        role: 'user',
        content: JSON.stringify({
          question: text,
          selected: current,
          selectedInstance,
          metrics: entities.map((e) => ({
            id: e.id,
            p95ms: e.p95,
            priorP95ms: e.prior,
            errorPercent: e.error,
            priorErrorPercent: e.baseline,
            instances: e.instances.map((r, index) => ({
              index,
              p95ms: r.p95,
              cpu: r.cpu,
              hostCPU: r.hostCPU,
            })),
          })),
        }),
      },
    ],
  };
  let command;
  for await (const frame of streamAgent(req, signal)) {
    if (signal.aborted) return;
    if (frame.kind !== 'toolCalls') continue;
    if (command || frame.calls?.length !== 1) return;
    command = frame.calls[0]?.function;
    if (!command) return;
  }
  return signal.aborted ? undefined : validate(command);
}
