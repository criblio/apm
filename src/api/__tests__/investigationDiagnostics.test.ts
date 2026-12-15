import { expect, it } from 'vitest';
import { investigationLink } from '../../routes/paths';
import { investigationDiagnostics } from '../investigationDiagnostics';

it('copies the public installed path with no question or query string', () => {
  expect(investigationLink('session-1', '/app-ui/__dev__apm/', 'https://example.invalid'))
    .toBe('https://example.invalid/apps/a/__dev__apm/investigate/session-1');
});

it('bounds diagnostics and only copies event types, counts and safe integers', () => {
  const user = { role: 'user', content: 'private question' };
  const entries = [user, { kind: 'heldCall', approvalId: 'private' }, user, { ...user, content: 'private replacement' },
    { role: 'private' }, ...Array(34).fill({ role: 'tool', content: 'private result' })];
  const output = investigationDiagnostics({
    sessionId: 'private session', lastSettled: 'private', approvals: ['private'], state: 'private',
    turns: Array(68).fill({ seq: 'private', inboxProgress: { lastMessageSeq: -1, messageDone: 'private' },
      interrupted: 'private', transcript: entries }),
  });
  expect(output).not.toContain('private');
  const summary = JSON.parse(output);
  expect(summary).toMatchObject({ state: 'unknown', lastSettled: null, pendingApprovals: 1, omittedTurns: 4 });
  expect(summary.turns).toHaveLength(64);
  expect(summary.turns[0]).toMatchObject({
    seq: null, lastMessageSeq: null, messageDone: false, interrupted: false, omittedEvents: 7,
  });
  expect(summary.turns[0].events.slice(0, 5)).toEqual(['question 1', 'approval requested', 'question 1', 'question 2', 'other']);
});
