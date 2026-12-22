import { expect, it } from 'vitest';
import { getCurrentDataset } from '@criblio/app-utils/backend-state';
import { applicationList, installedApplication, parseRegistry, registration, type Registry } from '../applications';
import { appLink, applicationPath } from '../../routes/paths';

const empty: Registry = { version: 1, applications: [] };
const installed = { dataset: 'current', eventDataset: 'apm_events' };
const source = { name: 'Payments', kind: 'dataset' as const, dataset: 'orders' };
const row = { ...source, id: 'app-' + '1'.repeat(32) };

it('presents the installed binding without writing, replacing the source or renaming its resources', () => {
  const before = getCurrentDataset();
  const primary = installedApplication(installed);
  expect(primary).toEqual({ id: 'primary', name: 'current', dataset: 'current', kind: 'dataset' });
  expect(applicationList(empty, { dataset: 'current' })).toEqual([primary]);
  const alias = registration(empty, installed, { ...primary, name: 'First' }, primary.id);
  const added = registration(alias.next, installed, source);
  expect(added.row.id).toMatch(/^app-[0-9a-f]{32}$/);
  expect(applicationList(added.next, installed)).toEqual([alias.row, added.row]);
  expect(empty.applications).toEqual([]);
  expect(getCurrentDataset()).toBe(before);
  expect(applicationList(added.next, { dataset: 'new_source' })[0].name).toBe('new_source');
  const reset = { dataset: 'current', eventDataset: 'apm_events_r1234567890abcdef' };
  expect(applicationList(added.next, reset)).toEqual([{ ...primary, id: 'primary-r1234567890abcdef' }, added.row]);
});

it('preserves a view ID across renames and never substitutes a different source', () => {
  const added = registration(empty, installed, { ...source, kind: 'view' });
  const { id } = added.row;
  const renamed = registration(added.next, installed, { ...added.row, name: '  Store  ' }, id);
  expect(renamed.next.applications).toEqual([{ ...added.row, name: 'Store' }]);
  expect(appLink(applicationPath(id), '/app-ui/apm', 'https://example.org')).toBe('https://example.org/apps/a/apm/applications/' + id);
  expect(() => registration(added.next, installed, source, id)).toThrow(/changed/);
  expect(() => registration(added.next, installed, { ...added.row, dataset: 'other' }, id)).toThrow(/changed/);
  expect(() => registration(added.next, installed, { ...source, name: 'Other' })).toThrow(/already belongs/);
  expect(() => registration(added.next, installed, { ...source, dataset: 'other', name: 'PAYMENTS' })).toThrow(/different/);
  expect(() => registration(empty, installed, { ...source, dataset: installed.dataset })).toThrow(/already belongs/);
  expect(() => registration(empty, { ...installed, eventDataset: 'history' }, { ...source, dataset: 'history' })).toThrow(/valid/);
});

it('rejects a new reserved view ID without breaking the rest of an older directory', () => {
  const legacy = { ...row, kind: 'view' as const, dataset: 'orders_view' };
  expect(() => registration(empty, installed, legacy)).toThrow(/valid/);
  const registry = parseRegistry({ version: 1, applications: [legacy] });
  expect(registration(registry, installed, { ...source, name: 'Billing' }).next.applications[0]).toEqual(legacy);
});

it('rejects corrupt, ambiguous or newer registry data', () => {
  for (const raw of [null, [], {}, { version: 3, applications: [] }, { ...empty, active: row.id }]) {
    expect(() => parseRegistry(raw)).toThrow(/registry/);
  }
  for (const malformed of [
    { id: '../other' }, { id: 'primary-x' }, { id: 42 }, { name: '' }, { name: '\u202eabc' },
    { name: 'x'.repeat(81) }, { kind: 'metrics' }, { dataset: 'metrics' }, { dataset: 'apm_events' },
    { dataset: 'apm_events_r1234567890abcdef' }, { dataset: 'all" | limit 10' }, { dataset: 'x/y' },
    { kind: 'view', dataset: 'a-b' }, { trigger: true },
  ]) expect(() => parseRegistry({ ...empty, applications: [{ ...row, ...malformed }] })).toThrow(/registry/);
  const other = { name: 'Other', dataset: 'different', id: 'app-' + '2'.repeat(32) };
  for (const duplicate of [{ id: row.id }, { name: 'payments' }, { dataset: row.dataset }]) {
    expect(() => parseRegistry({ ...empty, applications: [row, { ...row, ...other, ...duplicate }] })).toThrow(/registry/);
  }
});
