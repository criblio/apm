import { initialize, type Context } from './lifecycle.js';

// The scheduler and Settings have exactly the same authority. Ignore the body.
export async function onRequest(request: Request, context: Context) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  return initialize(context);
}
