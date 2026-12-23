import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const read = (path: string) => readFileSync('config/' + path, 'utf8');
const yaml = (path: string) => parse(read(path), { maxAliasCount: 0, uniqueKeys: true });
const instructions = read('agents/apm/agent.md');
const search = '/m/default_search/search';

describe('the APM installation contains a single bounded Investigator', () => {
  it('ships a definition without private files or agent workspace contents', () => {
    expect(readdirSync('config/agents').sort()).toEqual(['apm', 'telemetry-mapper']);
    expect(readdirSync('config/agents/telemetry-mapper').sort()).toEqual(['agent.md', 'agent.yml']);
    expect(yaml('agents/telemetry-mapper/agent.yml')).toStrictEqual({
      description: expect.stringMatching(/^[^\n]+$/),
      model: 'default',
      limits: { maxTurnsPerMessage: 4, maxMessageSeconds: 60 },
    });
    expect(readdirSync('config/agents/apm').sort()).toEqual(['agent.md', 'agent.yml', 'policies.yml']);
    expect(yaml('agents/apm/agent.yml')).toStrictEqual({
      description: expect.stringMatching(/^[^\n]+$/),
      model: 'default',
      limits: { maxTurnsPerMessage: 32, maxMessageSeconds: 300 },
    });
  });

  it('provides a parseable report example for the APM caller', () => {
    const example = instructions.match(/```json\s+([\s\S]*?)\s+```/);
    expect(JSON.parse(example?.[1] ?? 'null')).toStrictEqual({
      headline: '',
      conclusion: '',
      evidence: [{ source: '', window: '', finding: '' }],
      confidence: 'unknown',
      gaps: [],
      nextSteps: [],
    });
  });

  it('requires metrics first, time-bounded comparisons and polling before rendering trace results', () => {
    expect(instructions).toContain('alone mean zero observed failures');
    expect(instructions).toContain('If the entire operation');
    expect(instructions).toContain('coverage is incomplete');
    const metrics = instructions.indexOf('GET ' + search + '/query?searchJobSource=metrics');
    expect(metrics).toBeGreaterThan(0);
    expect(metrics).toBeLessThan(instructions.indexOf('POST ' + search + '/jobs'));
    expect(instructions).toContain('at most eight metrics reads');
    expect(instructions).toContain('metricsRead is false');
    expect(instructions).toContain('running or queued job REQUIRES another GET');
    expect(instructions).toContain('trace_id, span_id, parent_span_id, service_name');
  });

  it('limits the app job grant to submission and keeps job deletion scoped to the agent', () => {
    const dataset = { object: search + '/datasets/*', actions: ['GET'] };
    const app = yaml('policies.yml');
    expect(app.policies).toContainEqual(dataset);
    expect(app.policies.filter((grant: { object: string }) => grant.object.startsWith(search + '/jobs')))
      .toEqual([{ object: search + '/jobs', actions: ['POST'] }]);
    const metrics = { object: search + '/query', actions: ['GET'] };
    expect(app.policies).toContainEqual(metrics);
    const agent = yaml('agents/apm/policies.yml');
    expect(agent).toStrictEqual({ policies: [
      dataset, metrics,
      { object: search + '/jobs', actions: ['POST'] },
      { object: search + '/jobs/*', actions: ['GET', 'DELETE'] },
      { object: search + '/jobs/*/results', actions: ['GET'] },
    ] });
    const documented = Array.from(instructions.matchAll(/\b(GET|POST|DELETE|PATCH|PUT) (\/[^\s?`]+)/g),
      ([, method, path]) => method + ' ' + path.replace('{id}', '*'));
    const granted = agent.policies.flatMap(({ actions, object }: { actions: string[]; object: string }) =>
      actions.map(method => method + ' ' + object));
    expect(documented.sort()).toEqual(granted.sort());
  });
});
