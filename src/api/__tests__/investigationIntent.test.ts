import { describe, expect, it } from 'vitest';
import type { AgentFrame, AgentRequest } from '../agent';
import { freshInvestigation, interpretInvestigation } from '../investigationIntent';

const original = {
  question: 'Investigate processing delays.', service: 'order-worker', earliest: '1797000000', latest: '1797021600',
  operation: 'Process', incidentId: 'old', knownSignals: ['private'], topology: [{ parent: 'upstream', child: 'downstream' }],
};
const signal = new AbortController().signal;
const input = 'Please diagnose search.gateway-v2 in the last 2 hours instead.';
function frame(args: unknown, name = 'route_investigation'): AgentFrame {
  return { kind: 'toolCalls', calls: [{ id: 'test', function: { name, arguments: JSON.stringify(args) } }] };
}
function reply(...responses: AgentFrame[]) {
  return async function* () { yield* responses; };
}

describe('server investigation intent', () => {
  it('accepts a literal service and rebuilds the scope from just the requested target and time', async () => {
    const redirect = { mode: 'review_service', service: 'search.gateway-v2' };
    let request!: AgentRequest;
    const send = async function* (req: AgentRequest) { request = req; yield frame(redirect); };
    const intent = await interpretInvestigation(input, original.service, signal, send);
    expect(intent).toEqual(redirect);
    expect(request.tools?.map(t => t.id)).toEqual(['route_investigation']);
    expect(request.context).toEqual({ resources: { availableDatasets: [] }, files: {} });
    expect(JSON.parse(request.messages[0].content!)).toEqual({
      task: expect.any(String), currentService: original.service, message: input,
    });
    expect(freshInvestigation(input, original, intent)).toEqual({
      question: input, service: 'search.gateway-v2', serviceReview: {}, earliest: '-2h', latest: 'now',
    });
  });

  it('keeps a prior explicit incident interval but drops its identifying context on a different topic', async () => {
    const topic = 'New topic. Review the Kafka outage.';
    const intent = await interpretInvestigation(topic, undefined, signal, reply(frame({ mode: 'new_question', service: '' })));
    expect(intent.mode).toBe('new_question');
    expect(freshInvestigation(topic, original, intent)).toEqual({
      question: topic, earliest: original.earliest, latest: original.latest,
    });
  });

  it('restarts the existing subject only on repeat and distinguishes service names from substrings', async () => {
    expect(freshInvestigation('Start again', original, { mode: 'repeat' })).toEqual({
      question: 'Start again', service: original.service, serviceReview: {}, earliest: original.earliest, latest: original.latest,
    });
    const route = reply(frame({ mode: 'review_service', service: 'worker' }));
    expect(await interpretInvestigation('Review worker.', undefined, signal, route)).toMatchObject({ service: 'worker' });
    for (const text of ['Review order-worker', 'Review worker.backend', 'Review workers']) {
      expect(await interpretInvestigation(text, undefined, signal, route)).toEqual({ mode: 'clarify' });
    }
  });

  it('keeps surrounding prose out of metrics and accepts quoted multi-word identifiers', async () => {
    const route = reply(frame({ mode: 'review_service', service: 'sales service' }));
    expect(await interpretInvestigation('Check the sales service.', undefined, signal, route)).toEqual({ mode: 'clarify' });
    expect(await interpretInvestigation('Check "sales service".', undefined, signal, route)).toEqual({
      mode: 'review_service', service: 'sales service',
    });
  });

  it('retains evidence for a comparison or a change of method', async () => {
    const same = reply(frame({ mode: 'continue', service: '' }));
    expect(await interpretInvestigation('Compare these calls with upstream', original.service, signal, same)).toEqual({ mode: 'continue' });
  });

  it('defers ambiguous, malformed, unsafe or unavailable decisions to the user', async () => {
    const valid = frame({ mode: 'continue' });
    for (const send of [
      reply(), reply(valid, valid), reply(frame({ mode: 'clarify' })),
      reply(frame({ mode: 'review_service', service: 'unmentioned' })),
      reply(frame({ mode: 'new_question', datasetId: 'other' })),
      reply(frame({ mode: 'continue' }, 'run_search')),
      reply(frame({ mode: 'continue' }), { kind: 'toolResult', content: 'untrusted' }),
      reply({ kind: 'text', content: 'restart' }), reply(frame({ mode: 'cancel' })),
      async function* () { yield valid; throw new Error('stream disconnected'); },
    ]) {
      expect(await interpretInvestigation(input, undefined, signal, send)).toEqual({ mode: 'clarify' });
    }
  });

  it('releases a stuck stream on navigation and ignores a late decision', async () => {
    const controller = new AbortController();
    let finish!: () => void;
    const deferred = new Promise<void>(resolve => { finish = resolve; });
    const pending = interpretInvestigation(input, undefined, controller.signal, async function* () {
      await deferred;
      yield frame({ mode: 'new_question' });
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    finish();
  });
});
