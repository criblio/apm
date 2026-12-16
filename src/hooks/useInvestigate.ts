import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { getCurrentDataset } from '@criblio/app-utils/dataset';
import { createStore } from '@criblio/app-utils/store';
import { areInvestigations } from '../api/appSettings';
import type { InvestigationSeed } from '../api/agentContext';
import { startSession, type Selection } from '../api/serverInvestigator';

interface Launch {
  seed: InvestigationSeed;
  result: Promise<{ session: Selection } | { error: string }>;
}

// Store the in-flight handoff only until Investigate mounts. A router
// refresh, back navigation or StrictMode remount cannot replay the POST.
export const investigationLaunch = createStore<Launch | null>(null);

export function useInvestigate() {
  const navigate = useNavigate();
  return useCallback((seed: InvestigationSeed) => {
    if (!areInvestigations.get()) {
      navigate('/investigate', { state: { seed } });
      return;
    }
    if (investigationLaunch.get()) return;
    const result = startSession(getCurrentDataset(), seed.question, AbortSignal.timeout(45_000), seed)
      .then(session => ({ session }), (err: unknown) => ({
        error: err instanceof Error ? err.message : 'Could not start an investigation. Check recent sessions.',
      }));
    investigationLaunch.set({ seed, result });
    navigate('/investigate');
  }, [navigate]);
}
