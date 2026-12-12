import type { ComponentType } from 'react';
import type { InvestigationSeed } from '../api/agentContext';

/** Integration points for Investigate, Alerts and Incident. A stored flag or
 * deep link cannot enable a provider. Wire ARE here after validation. */
export interface ServerInvestigations {
  View: ComponentType<{
    seed?: InvestigationSeed;
    investigationId: string | null;
    onSeedConsumed: () => void;
  }>;
  listRecentInvestigations(limit: number): Promise<Array<{
    id: string;
    incidentKey: string;
    alertId: string;
    status: string;
    createdAt: number;
    startedAt?: number | null;
    concludedAt?: number | null;
  }>>;
  fetchInvestigationStatus(id: string): Promise<{ conclusion: unknown }>;
  fetchInvestigationReportHeadline(id: string): Promise<string>;
}

export function useServerInvestigations(): ServerInvestigations | null {
  return null;
}
