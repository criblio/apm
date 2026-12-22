import { useEffect, useState } from 'react';
import { readRegistry, type Registry } from '../api/applications';

export function useApplicationRegistry(enabled = true) {
  const [registry, setRegistry] = useState<Registry>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void readRegistry(AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]))
      .then(value => { if (!controller.signal.aborted) setRegistry(value); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [enabled, attempt]);
  const refresh = () => {
    setRegistry(undefined);
    setFailed(false);
    setAttempt(value => value + 1);
  };
  return { registry, setRegistry, failed, refresh };
}
