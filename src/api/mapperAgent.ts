import { pause, parseJson, record, request, validId } from './agentSessions';
import { forSignal, roles, type Picks, type Profile, type Role, type Signal } from './telemetryMapping';

const sessions = '/agents/telemetry-mapper/sessions';
const invalid = 'ARE returned no verifiable mapping. Choose fields manually.';

export function mapperMessage(profile: Profile, type: Signal) {
  const fields = profile.fields.map(({ path, type, count }, index) => ({ index, path, type, count }));
  const message = JSON.stringify({ type, roles: Object.fromEntries(forSignal[type].map(key => [key, roles[key]])), fields });
  if (message.length > 16000) throw Error('The field inventory is too large for ARE. Choose fields manually.');
  return message;
}

export function parsePicks(answer: string, profile: Profile, type: Signal) {
  const data = parseJson(answer);
  if (!record(data) || !record(data.fields) || Object.keys(data).length !== 1) throw Error(invalid);
  const picks: Picks = {};
  for (const [key, index] of Object.entries(data.fields)) {
    const role = key as Role;
    if (!forSignal[type].includes(role) || typeof index !== 'number' || !Number.isInteger(index) ||
        !profile.fields[index] || Object.values(picks).includes(index)) throw Error(invalid);
    picks[role] = index;
  }
  if (!Object.keys(picks).length) throw Error(invalid);
  return picks;
}

export async function askMapper(profile: Profile, type: Signal, cancel: AbortSignal) {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(65_000)]);
  const message = mapperMessage(profile, type);
  const rows = await request('Starting the mapper', sessions, signal, { message });
  const id = rows[0]?.sessionId;
  if (rows.length !== 1 || !validId(id)) throw Error(invalid);
  for (let delay = 500; ; delay = Math.min(delay * 2, 4000)) {
    await pause(signal, delay);
    signal.throwIfAborted();
    const items = await request('Reading the mapper', sessions + '/' + id, signal);
    const { sessionId, turns, approvals = [], state, lastSettled } = items[0] ?? {};
    if (items.length !== 1 || (sessionId !== undefined && id !== sessionId) ||
        !Array.isArray(approvals) || approvals.length) throw Error(invalid);
    if (state === 'working' || (state === 'idle' && lastSettled === 0)) continue;
    if (state !== 'idle' || lastSettled !== 1 || !Array.isArray(turns) || turns.length !== 1) throw Error(invalid);
    const turn = turns[0];
    const entries = turn?.transcript;
    if (turn?.interrupted || turn?.seq !== 1 || turn?.inboxProgress?.messageDone !== true ||
        turn?.inboxProgress?.lastMessageSeq !== 1 || !Array.isArray(entries) || entries.length !== 2 ||
        entries[0]?.role !== 'user' || entries[0].content !== message || entries[1]?.role !== 'assistant' ||
        entries[1].tool_calls?.length || typeof entries[1].content !== 'string') throw Error(invalid);
    return parsePicks(entries[1].content, profile, type);
  }
}
