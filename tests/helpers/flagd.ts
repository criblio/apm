// GET discovery is independent of fault injection. Only a reviewed
// scenario may request a write and its cleanup owns just that flag.
// Requires FLAGD_UI_URL to point at a reachable flagd-ui (typically a
// `kubectl port-forward svc/flagd 4000:4000`). See .env.example.
//
// The /api/read endpoint returns the unwrapped `{"flags": {...}}` shape;
// the /api/write endpoint expects it wrapped in `{"data": {...}}`. The
// asymmetry is on flagd-ui's side, not a bug here.

interface FlagVariants {
  [variant: string]: unknown;
}

interface FlagDefinition {
  defaultVariant: string;
  variants: FlagVariants;
  description?: string;
  state?: string;
}

export interface FlagConfig {
  flags: Record<string, FlagDefinition>;
  [key: string]: unknown;
}

function baseUrl(): string {
  const url = process.env.FLAGD_UI_URL;
  if (!url) {
    throw new Error(
      'FLAGD_UI_URL is not set. Point it at a reachable flagd-ui (see .env.example). ' +
        'Example: kubectl -n otel-demo port-forward --address 0.0.0.0 svc/flagd 4000:4000',
    );
  }
  return url.replace(/\/$/, '');
}

async function readConfig(): Promise<FlagConfig> {
  const resp = await fetch(`${baseUrl()}/api/read`, { signal: AbortSignal.timeout(15_000) });
  if (!resp.ok) {
    throw new Error(`GET ${baseUrl()}/api/read failed: ${resp.status}`);
  }
  return parseFlags(await resp.json());
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function parseFlags(payload: unknown): FlagConfig {
  const config = record(payload) && record(payload.data) ? payload.data : payload;
  if (!record(config) || !record(config.flags)) throw new Error('flagd: invalid flag catalog');
  for (const flag of Object.values(config.flags)) {
    if (!record(flag) || !record(flag.variants) || typeof flag.defaultVariant !== 'string'
        || !Object.hasOwn(flag.variants, flag.defaultVariant)) throw new Error('flagd: invalid variant catalog');
  }
  return config as FlagConfig;
}

export async function discoverFlags() {
  return (await readConfig()).flags;
}

export function unavailable(flags: FlagConfig['flags'], name: string, variant: string): string | undefined {
  const flag = Object.hasOwn(flags, name) && flags[name];
  if (!flag) return 'Flag absent from this environment';
  if (flag.state != null && flag.state !== 'ENABLED') return 'Flag disabled';
  if (!Object.hasOwn(flag.variants, 'off') || variant === 'off' || !Object.hasOwn(flag.variants, variant)) {
    return 'Unsupported activation or restore variant';
  }
  if (Object.values(flags).some(f => Object.hasOwn(f.variants, 'off') && f.defaultVariant !== 'off')) {
    return 'Another fault is active';
  }
}

async function writeConfig(inner: FlagConfig): Promise<void> {
  const resp = await fetch(`${baseUrl()}/api/write`, {
    method: 'POST',
    signal: AbortSignal.timeout(15_000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ data: inner }),
  });
  if (!resp.ok) {
    throw new Error(`POST ${baseUrl()}/api/write failed: ${resp.status}`);
  }
}

async function changeFlag(config: FlagConfig, name: string, variant: string): Promise<void> {
  const flag = config.flags?.[name];
  if (!flag) {
    throw new Error(`flagd: flag not found: ${name}`);
  }
  if (!Object.hasOwn(flag.variants, variant)) {
    throw new Error(
      `flagd: variant "${variant}" not in flag "${name}": ${Object.keys(flag.variants).join(', ')}`,
    );
  }
  flag.defaultVariant = variant;
  await writeConfig(config);
  if ((await readConfig()).flags[name]?.defaultVariant !== variant) {
    throw new Error(`flagd: failed to verify ${name}=${variant}`);
  }
}

// A scenario owns only the flag it activated. Re-read before restoring so
// other operators' edits to the rest of the config survive cleanup.
export async function beginFault(name: string, variant: string): Promise<() => Promise<void>> {
  const config = await readConfig();
  const reason = unavailable(config.flags, name, variant);
  if (reason) throw new Error(`flagd: ${reason} (${name}=${variant})`);
  const restore = async () => {
    const latest = await readConfig();
    const current = latest.flags[name]?.defaultVariant;
    if (current === 'off') return;
    if (current !== variant) throw new Error(`flagd: concurrent change to ${name}, stopping`);
    await changeFlag(latest, name, 'off');
  };
  try {
    await changeFlag(config, name, variant);
    return restore;
  } catch (error) {
    await restore();
    throw error;
  }
}
