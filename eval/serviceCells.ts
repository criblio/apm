// The Services table can be sorted and columns move. Match the exact service
// name (ad also occurs in load-generator) and the header's own text, ignoring
// its nested sort indicator. A missing header must not select the first cell.
export function serviceCell(service: string, column: 'Rate' | 'Errors' | 'p95' | 'p99'): string {
  if (!/^[\w.-]+$/.test(service)) throw new Error('Unexpected scenario service');
  const header = `thead/tr/th[normalize-space(text()[1])="${column}" or button[normalize-space(text()[1])="${column}"]]`;
  return `xpath=//table[${header}]/tbody/tr[td[1]/a/span[normalize-space(.)="${service}"]]` +
    `/td[position()=count(ancestor::table[1]/${header}/preceding-sibling::th)+1]`;
}

export function serviceDelta(service: string, column: 'Rate' | 'p95' | 'p99', direction: 'up' | 'down' = 'up'): string {
  const sign = direction === 'up' ? '+' : '-';
  return serviceCell(service, column) + `//*[starts-with(@aria-label,"vs previous window: ${sign}")]`;
}

// These assert what the chip renders. A nonzero value alone does not
// establish a new incident. The alert/event checks cover that separately.
export const positiveErrorRate = /^(?:[1-9]\d*\.\d+|0\.\d*[1-9]\d*)%/.source;
export const percentOrMore = /^[1-9]\d*\.\d+%/.source;
