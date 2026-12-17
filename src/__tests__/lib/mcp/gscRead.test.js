import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/gscClient', () => ({ getSearchConsole: vi.fn(), inspectUrls: vi.fn(), listSitemaps: vi.fn() }));
vi.mock('@/lib/serverCache', () => ({ getCached: vi.fn(), setCached: vi.fn() }));

const { getSearchConsole, inspectUrls } = await import('@/lib/gscClient');
const { getCached, setCached } = await import('@/lib/serverCache');
const { inspectGscUrls, listGscSites, queryGsc, shapeRows } = await import('@/lib/mcp/gscRead');

const siteUrl = 'sc-domain:a.com';
const query = vi.fn();
const list = vi.fn();
const base = { siteUrl, startDate: '2026-10-01', endDate: '2026-10-31' };
const row = (key, clicks, impressions, position) =>
  ({ keys: [key], clicks, impressions, ctr: clicks / impressions, position });

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  getSearchConsole.mockResolvedValue({ searchanalytics: { query }, sites: { list } });
  list.mockResolvedValue({ data: { siteEntry: [
    { siteUrl, permissionLevel: 'siteFullUser' },
    { siteUrl: 'sc-domain:b.com', permissionLevel: 'siteUnverifiedUser' },
  ] } });
});

it('lists only sites we can read', async () => {
  expect(await listGscSites()).toEqual([{ siteUrl, permission: 'siteFullUser' }]);
});

describe('queryGsc', () => {
  it("returns Google's totals, and filters and sorts the rows", async () => {
    query.mockImplementation(async ({ requestBody }) => ({ data: { rows: requestBody.dimensions
      ? [row('a', 9, 100, 1), row('b', 2, 50, 5), row('c', 1, 900, 8)]
      : [{ clicks: 40, impressions: 2000, ctr: 0.02, position: 6 }] } }));
    const result = await queryGsc({
      ...base, dimensions: ['query'], filters: [{ dimension: 'page', match: 'contains', value: '/blog' }],
      metricFilters: [{ field: 'position', match: 'gte', value: 4 }, { field: 'position', match: 'lte', value: 10 }],
      orderBy: { field: 'impressions', descending: true }, limit: 1,
    });
    expect(result).toMatchObject({
      totals: { clicks: 40 }, rows: [{ query: 'c', impressions: 900 }], rowCount: 1, matchingRows: 2, truncated: true,
    });
    expect(query).toHaveBeenCalledTimes(2);
    for (const [{ requestBody }] of query.mock.calls) {
      expect(requestBody.dimensionFilterGroups).toEqual([
        { filters: [{ dimension: 'page', operator: 'contains', expression: '/blog' }] },
      ]);
    }
  });

  it('asks only for totals without dimensions', async () => {
    query.mockResolvedValue({ data: {} });
    expect(await queryGsc(base)).toEqual({ totals: { clicks: 0, impressions: 0, ctr: 0, position: null } });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('refuses other sites and unknown sort fields', async () => {
    await expect(queryGsc({ ...base, siteUrl: 'sc-domain:b.com' })).rejects.toThrow('gsc_list_sites');
    await expect(queryGsc({ ...base, orderBy: { field: 'page' } })).rejects.toThrow("Can't sort");
    expect(query).not.toHaveBeenCalled();
  });

  it('explains a missing or expired connection', async () => {
    query.mockRejectedValue(new Error('invalid_grant'));
    await expect(queryGsc(base)).rejects.toThrow('connection expired');
    getSearchConsole.mockResolvedValue(null);
    await expect(queryGsc(base)).rejects.toThrow('not connected');
  });
});

describe('shapeRows', () => {
  it('puts dates in order and has no position for Discover', () => {
    const { rows } = shapeRows([
      { keys: ['2026-10-02'], clicks: 9, impressions: 10 },
      { keys: ['2026-10-01'], clicks: 1, impressions: 10 },
    ], { dimensions: ['date'], searchType: 'discover' });
    expect(rows.map((r) => [r.date, r.position])).toEqual([['2026-10-01', null], ['2026-10-02', null]]);
  });

  it('says when Google may have more rows than we read', () => {
    expect(shapeRows(Array(25000).fill(row('a', 1, 1, 1)), { dimensions: ['query'] }).sourceCapped).toBe(true);
  });
});

it('reuses cached URL checks and does not cache failures', async () => {
  getCached.mockImplementation(async (key) =>
    (key.endsWith('/cached') ? { url: 'https://a.com/cached', verdict: 'PASS' } : null));
  inspectUrls.mockResolvedValue([{ url: 'https://a.com/new', error: 'nope' }]);
  const results = await inspectGscUrls({ siteUrl, urls: ['https://a.com/new', 'https://a.com/cached'] });
  expect(results.map((r) => r.url)).toEqual(['https://a.com/new', 'https://a.com/cached']);
  expect(inspectUrls).toHaveBeenCalledWith(expect.anything(), siteUrl, ['https://a.com/new']);
  expect(setCached.mock.calls.some(([key]) => key.includes('inspect'))).toBe(false);
});
