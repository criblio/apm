// One monitored application per browser document. This module also runs in
// the CLI and in the backend, where a URL must never select the writer.
export const applicationIdPattern = /^app-[0-9a-f]{32}$/;

export function monitoringPath(id: string) {
  if (!applicationIdPattern.test(id)) throw Error('Invalid application ID.');
  return '/applications/' + id + '/monitor';
}

export function resources(id?: string) {
  if (!id) return { path: '', searchPrefix: 'criblapm__', settings: 'settings/app', suffix: '', events: undefined };
  const path = monitoringPath(id);
  const suffix = '_a' + id.slice(4);
  return { path, searchPrefix: 'apm_' + id.slice(4) + '__', settings: 'applications/' + id + '/settings',
    suffix, events: 'apm_events' + suffix };
}

export function monitoringId(path: string, base: string) {
  const root = base.replace(/\/$/, '');
  if (!path.startsWith(root + '/')) return;
  return /^\/applications\/(app-[0-9a-f]{32})\/monitor(?:\/|$)/.exec(path.slice(root.length))?.[1];
}

// Only an opaque ID comes from the route. The registry, source metadata
// and settings still need to agree before a page or query can mount.
export const activeId = typeof window === 'undefined' || !window.location ? undefined
  : monitoringId(window.location.pathname, window.CRIBL_BASE_PATH ?? '/');
export const scope = resources(activeId);
export const scheduledId = (name: string) => scope.searchPrefix + name;

// Search requires unique display names across the workspace as well as
// unique IDs. Application renames must not invalidate installed schedules.
export const scheduledName = (title: string) => activeId ? title + ' - ' + activeId.slice(4) : title;
