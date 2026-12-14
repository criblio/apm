import type { SurfaceCheck } from './types.js';

// The Services table can be sorted and columns move. Match the exact service
// name (ad also occurs in load-generator) and the header's own text, ignoring
// its nested sort indicator. A missing header must not select the first cell.
type Column = 'Rate' | 'Errors' | 'p95' | 'p99';

function cellPath(service: string, column: Column): string {
  if (!/^[\w.-]+$/.test(service)) throw new Error('Unexpected scenario service');
  const header = `thead/tr/th[normalize-space(text()[1])="${column}" or button[normalize-space(text()[1])="${column}"]]`;
  return `//table[${header}]/tbody/tr[td[1]/a/span[normalize-space(.)="${service}"]]` +
    `/td[position()=count(ancestor::table[1]/${header}/preceding-sibling::th)+1]`;
}

export function serviceCell(service: string, column: Column): string {
  return 'xpath=' + cellPath(service, column);
}

export function serviceDelta(service: string, column: Column | Column[], direction: 'up' | 'down' = 'up'): string {
  const sign = direction === 'up' ? '+' : '-';
  const paths = (Array.isArray(column) ? column : [column]).map(name => cellPath(service, name));
  return `xpath=(${paths.join(' | ')})//*[starts-with(@aria-label,"vs previous window: ${sign}")]`;
}

// checkMap already verifies the selected service and both sets of plots.
// Require a measured p95 in the pinned inspector as well.
export const mapLatency: SurfaceCheck = {
  surface: 'mapP95Latency',
  page: 'systemArch',
  locator: '[aria-label="Selected map entity"] dt:text-is("p95 latency") + dd',
  assertion: 'textMatches',
  pattern: /^(?=[\d.]*[1-9])\d+(?:\.\d+)? (?:μs|ms|s)$/.source,
  timeoutMs: 15_000,
};

// A downstream service can slow a request without owning the root span.
// TraceTable exposes the full list of participating services in the count cell.
export function traceParticipant(service: string) {
  if (!/^[\w.-]+$/.test(service)) throw new Error('Unexpected scenario service');
  return '[aria-label="traces"] table tbody tr td:is(' +
    `[title="${service}"],[title^="${service}, "],[title$=", ${service}"],[title*=", ${service}, "])`;
}

// These assert what the chip renders. A nonzero value alone does not
// establish a new incident. The alert/event checks cover that separately.
export const positiveErrorRate = /^(?:[1-9]\d*\.\d+|0\.\d*[1-9]\d*)%/.source;
export const percentOrMore = /^[1-9]\d*\.\d+%/.source;

// A panel that renders correctly for a healthy service is not evidence
// that the operator can actually see a fault and reach a failed trace.
export function errorEvidence(service: string): SurfaceCheck[] {
  return [
    {
      surface: 'serviceErrorTrace_' + service, page: 'serviceErrors',
      locator: '[aria-label="errors"] li a[href*="/trace/"]',
      assertion: 'visible', timeoutMs: 15_000,
    },
    {
      surface: 'mapErrorRate_' + service, page: 'systemArch',
      locator: '[aria-label="Selected map entity"] dt:text-is("Error rate") + dd',
      assertion: 'textMatches', pattern: positiveErrorRate, timeoutMs: 15_000,
    },
  ];
}

// Issue descriptions, root-cause hints and incident titles can mention
// other services. Only the service field identifies a match.
export function issueFor(service: string) {
  return `[class*="wrap"]:has(span:text-matches("^Detected Issues")) a span[class*="svcName"]:text-is(${JSON.stringify(service)})`;
}

export function activeAlertFor(service: string) {
  return `table tbody tr:has(td:nth-child(2) a:text-is(${JSON.stringify(service)})):has(td:first-child :is(:text-is("Firing"), :text-is("Pending")))`;
}

export function incidentFor(service: string) {
  return `table tbody tr:has(td:nth-child(4) span:text-is(${JSON.stringify(service)})):has(td:first-child :is(:text-is("Open"), :text-is("Investigating"), :text-is("Identified")))`;
}

export const plottedLine = 'svg:has(path[stroke][d]:not([d=""]))';

export function serviceChart(name: 'Request duration' | 'Request rate' | 'Error rate') {
  return `[role="group"][aria-label="${name}"] ${plottedLine}`;
}

export function serviceClass(service: string, kind: 'errors' | 'slow', caller?: string) {
  if (![service, caller ?? service].every(s => /^[\w.-]+$/.test(s))) throw new Error('Unexpected scenario service');
  const title = kind === 'slow' ? 'Slowest trace classes' : 'Error classes';
  const list = `[class*="wrap"]:has(span:text-matches("^${title}"))`;
  const byService = (name: string) => `li:has(span[class*="svcName"]:text-is("${name}"))`;
  // An offline dependency may only appear in its caller's operation or error message.
  const upstream = caller ? `, ${list} ${byService(caller)}:has-text("${service}")` : '';
  return `${list} ${byService(service)}${upstream}`;
}
