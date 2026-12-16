// Construct a small allowlisted event timeline. Never serialize the source
// transcript, tool arguments, response bodies, IDs or arbitrary error text.
type Row = Record<string, unknown>;
function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
}
function sequence(n: unknown) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function investigationDiagnostics(snapshot: Row) {
  const questions = new Map<string, number>();
  const turns = Array.isArray(snapshot.turns) ? snapshot.turns : [];
  const state = snapshot.state;
  return JSON.stringify({
    format: 'apm-session-v1',
    state: state === 'idle' || state === 'working' || state === 'inactive' ? state : 'unknown',
    lastSettled: sequence(snapshot.lastSettled),
    pendingApprovals: Array.isArray(snapshot.approvals) ? snapshot.approvals.length : 0,
    omittedTurns: Math.max(0, turns.length - 64),
    turns: turns.slice(-64).map(value => {
      const turn = row(value);
      const progress = row(turn.inboxProgress);
      const entries = Array.isArray(turn.transcript) ? turn.transcript : [];
      return {
        seq: sequence(turn.seq),
        lastMessageSeq: sequence(progress.lastMessageSeq),
        messageDone: progress.messageDone === true,
        interrupted: turn.interrupted === true,
        events: entries.slice(0, 32).map(item => {
          const entry = row(item);
          if (entry.kind === 'heldCall') return 'approval requested';
          if (entry.role === 'user') {
            if (typeof entry.content !== 'string') return 'unreadable question';
            if (!questions.has(entry.content)) questions.set(entry.content, questions.size + 1);
            return 'question ' + questions.get(entry.content);
          }
          if (entry.role === 'assistant') {
            return Array.isArray(entry.tool_calls) && entry.tool_calls.length ? 'tool call' : 'assistant';
          }
          if (entry.role === 'tool') return 'tool result';
          return 'other';
        }),
        ...(entries.length > 32 && { omittedEvents: entries.length - 32 }),
      };
    }),
  });
}
