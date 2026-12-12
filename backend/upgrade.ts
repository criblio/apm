import { initialize, validHook, type Context } from './lifecycle.js';

export async function onRequest(request: Request, context: Context) {
  if (!await validHook(request, context, 'upgrade')) return new Response(null, { status: 400 });
  return initialize(context);
}
