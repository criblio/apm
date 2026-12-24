import type { SignalLink } from '../api/mappedSignals';
import { scope } from '../api/applicationScope';
import { apiUrl } from '../api/cribl';
/**
 * Canonical in-app route paths that are referenced from more than one
 * place, so a rename can't leave a dangling link behind.
 *
 * CONFIGURATION_PATH is the settings/provisioning page. It is
 * deliberately `/configuration`, NOT `/settings`: the Cribl host shell
 * intercepts any pack route whose path contains "settings", so the page
 * was renamed in v0.11.2. The App route, the sidebar item, and the
 * provisioning banner's "Open settings" link all resolve to this one
 * constant — v0.11.2 renamed the route but missed the banner, which
 * sent users to a dead `/settings` (a 404) with no way to reach or
 * clear provisioning.
 */
export const CONFIGURATION_PATH = '/configuration';
export const SETUP_PATH = '/setup';
export const APPLICATIONS_PATH = '/applications';
export const APPLICATION_PATH = APPLICATIONS_PATH + '/:applicationId/*';

export function applicationPath(id: string) {
  return APPLICATIONS_PATH + '/' + encodeURIComponent(id);
}

export const MAPPED_PATH = APPLICATIONS_PATH + '/:applicationId/signals/:view/:panel';
export const logPanels = ['overview', 'services', 'logs', 'errors'] as const;
export type LogPanel = typeof logPanels[number];
export function isLogPanel(value: string | undefined): value is LogPanel {
  return logPanels.some(tab => tab === value);
}

export function mappedPath(id: string, view: string, panel: LogPanel | 'metrics' | 'traces' | 'map' | 'health') {
  return applicationPath(id) + '/signals/' + encodeURIComponent(view) + '/' + panel;
}

export function signalPath(id: string, link: SignalLink) {
  return mappedPath(id, link.view, link.type === 'logs' ? 'overview' : link.type === 'spans' ? 'traces' : 'metrics');
}

export function investigationPath(sessionId?: string) {
  return sessionId ? '/investigate/' + encodeURIComponent(sessionId) : '/investigate';
}

// The shell synchronizes path changes, but the iframe's /app-ui/ address
// is not the public bookmark. Use the installation mount and the minimal app route.
export function investigationLink(sessionId: string, base: string, origin: string) {
  return appLink(investigationPath(sessionId), base, origin);
}

export function appLink(path: string, base: string, origin: string) {
  return installationLink(scope.path + path, base, origin);
}

export function installationLink(path: string, base = window.CRIBL_BASE_PATH ?? '/', origin = new URL(apiUrl(), location.origin).origin) {
  const install = /^\/app-ui\/([a-zA-Z0-9_-]+)\/?$/.exec(base);
  const prefix = install ? '/apps/a/' + install[1] : base.replace(/\/$/, '');
  return new URL(prefix + path, origin).href;
}
