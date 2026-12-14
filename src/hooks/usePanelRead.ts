import { useEffect, useState } from 'react';
// The Search client wraps HTTP errors in SearchJobError. Check the cause
// for the status but never display raw HTTP response bodies.
export function panelMessage(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : '';
  return /403|denied|forbidden/i.test(message + ' ' + cause)
    ? 'Access denied. Ask an administrator to check your Search dataset access and app permissions.'
    : message;
}

/** Independent panels cancel on unmount and input changes. Keep prior results only when refreshing the same inputs. */
export function usePanelRead<T>(
  load: ((signal: AbortSignal) => Promise<T>) | null,
  refresh: number,
) {
  const [result, setResult] = useState<{
    request: typeof load; data?: T; error?: string; revision: number;
  }>();
  useEffect(() => {
    if (!load) return;
    const abort = new AbortController();
    const { signal } = abort;
    void load(signal).then(data => {
      if (!signal.aborted) setResult({ request: load, data, revision: refresh });
    }, (err: unknown) => {
      if (signal.aborted) return;
      const error = panelMessage(err);
      setResult(prev => ({
        request: load, revision: refresh, error, data: prev?.request === load ? prev.data : undefined,
      }));
    });
    return () => abort.abort();
  }, [load, refresh]);
  const match = result?.request === load ? result : undefined;
  return {
    data: match?.data,
    error: match?.revision === refresh ? match.error : undefined,
    loading: !!load && match?.revision !== refresh,
  };
}
