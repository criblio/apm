import { hostsQuery, placements, hostLimit } from './mappedHosts';
import { runQuery } from './cribl';
import { verifyLink, type SignalLink } from './mappedSignals';
import { serviceLimit } from './mappedLogStats';
import {
  directoryQuery,
  observations,
  serviceQuery,
  evidence,
  type Reading,
  type Evidence,
  type Observation,
} from './mappedServices';

// Bound fan-out and queue sequentially. Isolate denied or changed links.
// An incomplete refresh keeps the previous panel data via usePanelRead.
export const viewLimit = 8;
export async function readViews<T>(
  links: SignalLink[],
  signal: AbortSignal,
  read: (link: SignalLink, query: string) => Promise<Omit<Reading<T>, 'link'>>,
) {
  const results: Reading<T>[] = [];
  for (const link of links.slice(0, viewLimit)) {
    signal.throwIfAborted();
    try {
      const definition = await verifyLink(link, signal);
      signal.throwIfAborted();
      results.push({ link, ...(await read(link, String(definition.query))) });
    } catch {
      signal.throwIfAborted();
      results.push({ link, rows: [], unavailable: true });
    }
  }
  if (results.every((group) => group.unavailable))
    throw Error('Could not verify or read the linked views. Check Search permissions and view definitions.');
  return results;
}

export function readDirectory(links: SignalLink[], range: string, signal: AbortSignal) {
  return readViews<Observation>(links, signal, async (link) => {
    const raw = await runQuery(directoryQuery(link), range, 'now', serviceLimit + 1, signal);
    return { rows: observations(link, raw), truncated: raw.length > serviceLimit };
  });
}

export function readService(links: SignalLink[], service: string, seconds: number, signal: AbortSignal) {
  const end = Math.floor(Date.now() / 1000);
  return readViews<Evidence>(links, signal, async (link, query) => {
    const raw = await runQuery(
      serviceQuery(link, service, end - seconds),
      String(end - 2 * seconds),
      String(end),
      41,
      signal,
    );
    const result = { rows: raw.slice(0, 40).map((row) => evidence(link, row)), truncated: raw.length > 40 };
    if (!result.rows.some((r) => r.current) || !/"host\.(id|name)"/.test(query)) return result;
    try {
      await verifyLink(link, signal);
      const rows = await runQuery(
        hostsQuery(link.view, service),
        String(end - seconds),
        String(end),
        hostLimit + 1,
        signal,
      );
      return { ...result, hosts: placements(rows), moreHosts: rows.length > hostLimit };
    } catch {
      signal.throwIfAborted();
      return { ...result, hostError: true };
    }
  });
}
