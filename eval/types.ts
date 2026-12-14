export interface SurfaceCheck {
  surface: string;
  /** `incident` navigates Alerts → the incident row containing the
   * scenario's expectedService → its drill-in page (P4.4). */
  page: 'home' | 'overview' | 'services' | 'serviceDetail' | 'serviceErrors' | 'serviceTraces' | 'systemArch' | 'metrics' | 'alerts' | 'errors' | 'incident';
  locator: string;
  /** Native label to select before evaluating the returned series. */
  groupBy?: string;
  assertion: 'visible' | 'countGt0' | 'textMatches';
  pattern?: string;
  timeoutMs: number;
}

export interface KqlCheck {
  surface: string;
  query: string;
  earliest: string;
  latest: string;
  assertion: 'rowCountGt0' | 'fieldMatches';
  field?: string;
  pattern?: string;
  timeoutMs: number;
  pollIntervalMs?: number;
}

export type Exposure = (activatedAt?: number) => Promise<{ reason?: string; metric?: string }>;

export interface ScenarioDeclaration {
  /** Requires deliberate selection via --scenario even during a full run. */
  explicitOnly?: boolean;
  /** Check baseline eligibility, then require fresh fault-specific evidence. */
  exposure?: Exposure;
  name: string;
  /** flagd feature-flag this scenario manipulates. Omit for scenarios
   * that observe the natural state of the system (e.g. leak detection)
   * rather than a triggered fault — the engine skips the flag-flip
   * step when flag is absent. */
  flag?: string;
  variant?: string;
  /** Additional reviewed variants, in preference order. Never guess from flag names. */
  alternateVariants?: string[];
  /** A reason means the passive condition is absent or unverified. */
  observe?: () => Promise<string | undefined>;
  expectedService: string;
  telemetryWaitMs: number;
  cooldownMs: number;
  /** For scenarios with an expected alert, the engine
   * appends the standard incident-layer checks from
   * eval/incidentChecks.ts: incident opened containing the service,
   * drill-in page renders, incident events + fold row present. */
  expectsIncident?: {
    label: string;
    signals: ('error_rate' | 'traffic_drop' | 'silent' | 'latency')[];
    timeoutMinutes?: number;
  };
  surfaceChecks: SurfaceCheck[];
  kqlChecks?: KqlCheck[];
  investigator?: {
    prompt: string;
    expectedRootCausePattern: string;
    waitMs: number;
  };
}

export interface SurfaceResult {
  surface: string;
  detected: boolean;
  latencyMs: number;
  /** First pass missed. The exact same assertion passed after a verified alert transition. */
  lateAfterMs?: number;
  error?: string;
}

export interface InvestigatorResult {
  completed: boolean;
  mentionsRootCause: boolean;
  score: number;
  /** Fixed categories only. The transcript and raw errors may contain private data. */
  failure?: 'AI session expired' | 'Investigator error' | 'missing summary' | 'timeout' | 'unavailable' | 'read failed';
}

export interface ScenarioResult {
  name: string;
  surfaces: SurfaceResult[];
  investigator?: InvestigatorResult;
  score: number;
  durationMs: number;
}

export interface RunResult {
  runId: string;
  commitSha: string;
  packVersion: string;
  installed?: string;
  scenarios: ScenarioResult[];
  ui?: SurfaceResult[];
  meanScore: number;
  unscored: string[];
  durationMs: number;
}
