import { expect, it, vi } from 'vitest';
import { reviewOwnership } from '../searchOwnership';

const status = (installationId = 'current') => ({ items: [{ state: 'succeeded', installationId }] });
function inventory(rows: unknown[]) {
  const get = vi.fn().mockResolvedValueOnce(status())
    .mockResolvedValueOnce({ count: rows.length, totalCount: rows.length, offset: 0, items: rows })
    .mockResolvedValueOnce(status());
  const write = vi.fn(() => { throw new Error('unexpected write'); });
  return { get, post: write, patch: write, del: write };
}

it('requires both app and installation identity and excludes private metadata', async () => {
  const http = inventory([
    { id: 'criblapm__one', appOwner: { appId: 'apm', installationId: 'current' } },
    { id: 'criblapm__two', appOwner: { appId: 'apm', installationId: 'old' } },
    { id: 'criblapm__three', appOwner: { appId: 'other', installationId: 'current' } },
    { id: 'criblapm__four', appId: 'apm', user: 'private-user', query: 'private-query' },
    { id: 'criblapm__five', appOwner: { appId: 'apm' }, user: 'apm' },
    { id: 'criblapm__six', appId: 'apm' },
    { id: 'unrelated' },
  ]);
  const report = await reviewOwnership(http);
  expect(report.counts).toEqual({ currentInstallation: 1, otherInstallation: 1, otherApp: 1, creatorOnly: 1, unknown: 2 });
  expect(report.visible).toBe(6);
  expect(JSON.stringify(report)).not.toMatch(/private-|unrelated|installationId/);
  expect(http.post).not.toHaveBeenCalled();
});

it('rejects an installation change or absent installation identity', async () => {
  const http = inventory([]);
  http.get.mockReset().mockResolvedValueOnce(status()).mockResolvedValueOnce({
    items: [], offset: 0, totalCount: 0, count: 0,
  }).mockResolvedValueOnce(status('new'));
  await expect(reviewOwnership(http)).rejects.toThrow(/changed/);
  http.get.mockResolvedValueOnce(status(''));
  await expect(reviewOwnership(http)).rejects.toThrow(/deployed/);
});

it('rejects an incomplete inventory', async () => {
  const http = inventory([]);
  http.get.mockReset().mockResolvedValueOnce(status()).mockResolvedValueOnce({ items: [] });
  await expect(reviewOwnership(http)).rejects.toThrow(/inventory/);
});
