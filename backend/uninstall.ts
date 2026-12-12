import { validHook, type Context } from './lifecycle.js';

export async function onRequest(request: Request, context: Context) {
  if (!await validHook(request, context, 'uninstall')) return new Response(null, { status: 400 });
  // Cribl removes app KV. Never infer ownership of shared searches from their prefix.
  console.info('APM uninstall: shared Search resources retained', context.invocationId);
  return new Response(null, { status: 204 });
}
