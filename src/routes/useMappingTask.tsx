import { useCallback, useEffect, useRef, useState } from 'react';

export const labels = { logs: 'Logs', metrics: 'Metric events', spans: 'Spans' };
export function useMappingTask() {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);
  const run = useCallback(async (label: string, task: (signal: AbortSignal) => Promise<void>) => {
    if (active.current) return;
    const abort = new AbortController();
    active.current = abort;
    setError('');
    setBusy(label);
    try {
      await task(AbortSignal.any([abort.signal, AbortSignal.timeout(120_000)]));
    } catch (e) {
      if (!abort.signal.aborted) setError(e instanceof Error && e.name === 'Error' ? e.message :
        'Could not complete this step. Check Search and app access, then review the current state.');
    } finally {
      if (active.current === abort) active.current = null;
      if (!abort.signal.aborted) setBusy('');
    }
  }, []);
  const status = <>{busy && <p role="status">{busy}…</p>}{error && <p role="alert">{error}</p>}</>;
  return { busy: !!busy, failed: !!error, run, status, clear: () => setError('') };
}
