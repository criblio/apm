// GET discovery is independent of fault injection. Only a reviewed
// scenario may request a write and its cleanup owns just that flag.
// Requires FLAGD_UI_URL to point at a reachable flagd-ui (typically a
// `kubectl port-forward svc/flagd 4000:4000`). See .env.example.
//
// The /api/read endpoint returns the unwrapped `{"flags": {...}}` shape;
// the /api/write endpoint expects it wrapped in `{"data": {...}}`. The
// asymmetry is on flagd-ui's side, not a bug here.

import { isDeepStrictEqual } from 'node:util';

interface FlagVariants {
  [variant: string]: unknown;
}

interface FlagDefinition {
  defaultVariant: string;
  variants: FlagVariants;
  description?: string;
  state?: string;
  targeting?: unknown;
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

// The reviewed product exercise can select one product via a JSON Logic
// equality test. Its default and nonmatching branch must stay off. Do not
// evaluate arbitrary rules or broaden the set of affected products.
function productRule(name: string, flag: FlagDefinition): unknown[] | undefined {
  const target = flag.targeting;
  if (name !== 'productCatalogFailure' || !record(target) || Object.keys(target).length !== 1) return;
  const rule = target.if;
  if (!Array.isArray(rule) || rule.length !== 3 || rule[2] !== 'off' ||
      !['on', 'off'].includes(rule[1]) || !record(rule[0]) || Object.keys(rule[0]).length !== 1) return;
  const match = rule[0]['=='];
  if (Array.isArray(match) && match.length === 2 && record(match[0]) &&
      Object.keys(match[0]).length === 1 && match[0].var === 'product_id' &&
      typeof match[1] === 'string' && match[1].trim()) return rule;
}

export function currentVariant(name: string, flag: FlagDefinition): string | undefined {
  if (flag.targeting == null) return flag.defaultVariant;
  const rule = productRule(name, flag);
  if (!rule || flag.defaultVariant !== 'off') return undefined;
  return String(rule[1]);
}

export function unavailable(flags: FlagConfig['flags'], name: string, variant: string): string | undefined {
  const flag = Object.hasOwn(flags, name) && flags[name];
  if (!flag) return 'Flag absent from this environment';
  if (flag.state != null && flag.state !== 'ENABLED') return 'Flag disabled';
  if (!Object.hasOwn(flag.variants, 'off') || variant === 'off' || !Object.hasOwn(flag.variants, variant)) {
    return 'Unsupported activation or restore variant';
  }
  if (currentVariant(name, flag) == null || (flag.targeting != null && variant !== 'on')) {
    return 'Unsupported or inconsistent targeting rule';
  }
  if (Object.entries(flags).some(([key, f]) => Object.hasOwn(f.variants, 'off') && currentVariant(key, f) !== 'off')) {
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

function setVariant(config: FlagConfig, name: string, variant: string): void {
  if (!Object.hasOwn(config.flags, name)) throw new Error(`flagd: flag not found: ${name}`);
  const flag = config.flags[name];
  if (!Object.hasOwn(flag.variants, variant)) {
    throw new Error(
      `flagd: variant "${variant}" not in flag "${name}": ${Object.keys(flag.variants).join(', ')}`,
    );
  }
  if (flag.targeting == null) {
    flag.defaultVariant = variant;
    return;
  }
  const rule = productRule(name, flag);
  if (!rule || flag.defaultVariant !== 'off' || !['on', 'off'].includes(variant)) {
    throw new Error(`flagd: unsupported targeting rule for ${name}`);
  }
  rule[1] = variant;
}

async function changeFlags(config: FlagConfig, names: string[], variant: string): Promise<void> {
  for (const name of names) setVariant(config, name, variant);
  if (!names.length) return;
  await writeConfig(config);
  const latest = await readConfig();
  for (const name of names) {
    const flag = latest.flags[name];
    if (!flag || currentVariant(name, flag) !== variant ||
        !isDeepStrictEqual(flag.targeting, config.flags[name].targeting)) {
      throw new Error(`flagd: failed to verify ${name}=${variant}`);
    }
  }
}

/** The manual CLI uses the same rule selection and read-back as the runner. */
export async function setDemoFlag(name: string, variant: string): Promise<void> {
  const config = await readConfig();
  const names = name === '--all-off' && variant === 'off'
    ? Object.keys(config.flags).filter(key => Object.hasOwn(config.flags[key].variants, 'off') &&
        currentVariant(key, config.flags[key]) !== 'off')
    : [name];
  await changeFlags(config, names, variant);
}

// A scenario owns only the flag it activated. Re-read before restoring so
// other operators' edits to the rest of the config survive cleanup.
export async function beginFault(name: string, variant: string): Promise<() => Promise<void>> {
  const config = await readConfig();
  const reason = unavailable(config.flags, name, variant);
  if (reason) throw new Error(`flagd: ${reason} (${name}=${variant})`);
  const restore = async () => {
    const latest = await readConfig();
    const flag = latest.flags[name];
    const current = flag && currentVariant(name, flag);
    if (current === 'off') return;
    if (current !== variant || !isDeepStrictEqual(flag.targeting, config.flags[name].targeting)) {
      throw new Error(`flagd: concurrent change to ${name}, stopping`);
    }
    await changeFlags(latest, [name], 'off');
  };
  try {
    await changeFlags(config, [name], variant);
    return restore;
  } catch (error) {
    await restore();
    throw error;
  }
}
