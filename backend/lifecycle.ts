import { previewSearches } from './preview.js';
import { version } from '../package.json';

export interface Context {
  appId: string;
  invocationId: string;
}

const path = '/api/v1/kvstore/lifecycle/status';
const current = { schema: 1, version };

/** Only the app's own informational marker is writable here. KV is shared
 * with members, so never derive privileges, targets or actions from it. */
async function needsUpdate(): Promise<boolean> {
  const response = await fetch(path);
  if (response.status === 404 && response.headers.get('content-type')?.includes('application/json')) {
    const error = await response.json();
    if (typeof error?.message === 'string' && /^key not found$/i.test(error.message.trim())) return true;
  }
  if (!response.ok) throw new Error('KV read failed');
  const record = JSON.parse(await response.text());
  if (record?.schema !== current.schema || typeof record.version !== 'string') {
    throw new Error('Unsupported lifecycle record');
  }
  return record.version !== version;
}

export async function initialize(context: Context): Promise<Response> {
  try {
    if (await needsUpdate()) {
      const saved = await fetch(path, {
        method: 'PUT',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify(current),
      });
      if (!saved.ok) throw new Error('KV write failed');
      console.info('APM lifecycle initialized', version, context.invocationId);
    }
    const preview = await previewSearches();
    console.info('APM saved-search preview', JSON.stringify(preview), context.invocationId);
    return Response.json({ ...current, state: 'ready', preview });
  } catch {
    console.error('APM lifecycle check failed', context.invocationId);
    return Response.json({ state: 'unavailable' }, { status: 503 });
  }
}

export async function validHook(request: Request, context: Context, event: 'upgrade' | 'uninstall') {
  if (request.method !== 'POST') return false;
  const body = await request.json().catch(() => null);
  return body?.event === event && body.appId === context.appId &&
    (event === 'upgrade' ? body.toVersion : body.version) === version;
}
