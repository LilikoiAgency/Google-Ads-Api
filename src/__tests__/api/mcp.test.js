import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { insertOne } = vi.hoisted(() => ({ insertOne: vi.fn() }));
vi.mock('@/lib/mongoose', () => ({
  default: async () => ({ db: () => ({ collection: () => ({ createIndex: vi.fn(async () => {}), insertOne }) }) }),
}));
vi.mock('@/lib/mcp/googleAdsRead', async () => ({
  ...(await vi.importActual('@/lib/mcp/googleAdsRead')),
  listAccounts: vi.fn(), getResourceFields: vi.fn(), searchAds: vi.fn(),
}));

vi.mock('@/lib/mcp/ga4Read', async () => ({
  ...(await vi.importActual('@/lib/mcp/ga4Read')),
  listGa4Properties: vi.fn(), getGa4Fields: vi.fn(), runGa4Report: vi.fn(),
}));
vi.mock('@/lib/mcp/gscRead', async () => ({
  ...(await vi.importActual('@/lib/mcp/gscRead')),
  listGscSites: vi.fn(), queryGsc: vi.fn(), inspectGscUrls: vi.fn(), listGscSitemaps: vi.fn(),
}));

const { runGa4Report } = await import('@/lib/mcp/ga4Read');
const { inspectGscUrls, queryGsc } = await import('@/lib/mcp/gscRead');
const { AdsReadError, getResourceFields, listAccounts, searchAds } = await import('@/lib/mcp/googleAdsRead');
const { createAccessToken } = await import('@/lib/mcp/oauth');
const { DELETE, GET, POST } = await import('@/app/api/mcp/route.js');

const email = 'a@lilikoiagency.com';
let token;

const rpc = (method, params = {}, auth = token) => new Request('https://app.test/api/mcp', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
  },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});
const call = async (name, args = {}) =>
  (await (await POST(rpc('tools/call', { name, arguments: args }))).json()).result;

beforeEach(async () => {
  vi.resetAllMocks();
  insertOne.mockResolvedValue({});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubEnv('NEXTAUTH_URL', 'https://app.test');
  vi.stubEnv('MCP_JWT_SECRET', 'test-secret-that-is-at-least-32-chars');
  token = await createAccessToken(email);
});
afterEach(() => vi.unstubAllEnvs());

describe('access', () => {
  it.each([null, 'junk'])('asks for sign-in with token %s', async (auth) => {
    const res = await POST(rpc('tools/list', {}, auth));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(
      'Bearer resource_metadata="https://app.test/.well-known/oauth-protected-resource/api/mcp", scope="google_ads.read"');
  });
  it('only supports POST', async () => {
    expect((await GET()).status).toBe(405);
    expect((await DELETE()).status).toBe(405);
  });
});

describe('tools', () => {
  it('offers exactly these read-only tools', async () => {
    const { result } = await (await POST(rpc('tools/list'))).json();
    expect(result.tools.map((t) => t.name).sort()).toEqual([
      'ga4_get_fields', 'ga4_list_properties', 'ga4_run_report', 'get_resource_fields', 'gsc_inspect_url',
      'gsc_list_sitemaps', 'gsc_list_sites', 'gsc_query', 'list_accounts', 'search',
    ]);
    expect(result.tools.every((t) => t.annotations.readOnlyHint === true)).toBe(true);
  });

  it('shows the Lilikoi name and icon', async () => {
    const { result } = await (await POST(rpc('initialize', {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' },
    }))).json();
    expect(result.serverInfo).toMatchObject({ title: 'Lilikoi Marketing Data', websiteUrl: 'https://app.test' });
    expect(result.serverInfo.icons.map((icon) => icon.src)).toEqual([
      'https://app.test/apple-touch-icon.png', 'https://app.test/lilikoi-icon.svg',
    ]);
  });

  it('keeps instructions and descriptions under the 2 KB some clients allow', async () => {
    const { result: init } = await (await POST(rpc('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' },
    }))).json();
    const { result } = await (await POST(rpc('tools/list'))).json();
    expect(init.instructions).toContain('_micros');
    for (const text of [init.instructions, ...result.tools.map((t) => t.description)]) {
      expect(text.length).toBeLessThan(2000);
    }
  });

  it('runs an Analytics report and records the property', async () => {
    runGa4Report.mockResolvedValue({ rows: [] });
    const dimensionFilters = [{ field: 'country', match: 'equals', value: 'United States' }];
    await call('ga4_run_report', {
      property_id: 'properties/1', start_date: '30daysAgo', end_date: 'yesterday', metrics: ['sessions'],
      dimension_filters: dimensionFilters,
    });
    expect(runGa4Report).toHaveBeenCalledWith(expect.objectContaining({
      propertyId: 'properties/1', startDate: '30daysAgo', endDate: 'yesterday', metrics: ['sessions'], dimensionFilters,
    }));
    expect(insertOne.mock.calls[0][0]).toMatchObject({ tool: 'ga4_run_report', target: 'properties/1', ok: true });
  });

  it('queries Search Console and names it in unexpected errors', async () => {
    queryGsc.mockRejectedValue(new Error('token=secret'));
    const metricFilters = [{ field: 'position', match: 'lte', value: 10 }];
    const result = await call('gsc_query', {
      site_url: 'sc-domain:a.com', start_date: '2026-10-01', end_date: '2026-10-31', dimensions: ['query'],
      metric_filters: metricFilters,
    });
    expect(queryGsc).toHaveBeenCalledWith(expect.objectContaining({
      siteUrl: 'sc-domain:a.com', dimensions: ['query'], metricFilters,
    }));
    expect(result).toMatchObject({ isError: true, content: [{ text: 'Something went wrong reading Search Console.' }] });
  });

  it('refuses bad dates and too many URLs', async () => {
    await call('gsc_query', { site_url: 's', start_date: '30daysAgo', end_date: '2026-10-31' });
    await call('gsc_inspect_url', { site_url: 's', urls: Array.from({ length: 11 }, (_, i) => `https://a.com/${i}`) });
    expect(queryGsc).not.toHaveBeenCalled();
    expect(inspectGscUrls).not.toHaveBeenCalled();
  });

  it('explains money, conversions and dates', async () => {
    const { result } = await (await POST(rpc('tools/list'))).json();
    const { description } = result.tools.find((t) => t.name === 'search');
    for (const text of ['_micros', 'average_cost', 'average_cpc', 'average_cpe', 'trueview_average_cpv', 'active_view_cpm', 'cost_per_', 'conversions_value', 'metrics.conversions', 'metrics.all_conversions', 'DURING LAST_30_DAYS', 'currenc', 'truncated']) {
      expect(description).toContain(text);
    }
  });

  it('lists accounts and looks up fields', async () => {
    listAccounts.mockResolvedValue([{ id: '1', name: 'Acme' }]);
    getResourceFields.mockResolvedValue({ resource: 'campaign', selectable: [] });
    expect(JSON.parse((await call('list_accounts')).content[0].text)).toEqual({ accounts: [{ id: '1', name: 'Acme' }] });
    expect(JSON.parse((await call('get_resource_fields', { resource: 'campaign' })).content[0].text).resource).toBe('campaign');
    expect(getResourceFields).toHaveBeenCalledWith('campaign');
  });

  it('searches and records who did it, without results or filters', async () => {
    const found = { rows: [{ 'campaign.name': 'Brand' }], rowCount: 1, truncated: false };
    searchAds.mockResolvedValue(found);
    const result = await call('search', {
      customer_id: '123-456-7890', resource: 'campaign', fields: ['campaign.name'],
      conditions: ["campaign.name = 'Brand'"], orderings: ['campaign.name'], limit: 5,
    });
    expect(JSON.parse(result.content[0].text)).toEqual(found);
    expect(searchAds).toHaveBeenCalledWith({
      customerId: '123-456-7890', resource: 'campaign', fields: ['campaign.name'],
      conditions: ["campaign.name = 'Brand'"], orderings: ['campaign.name'], limit: 5,
    });
    expect(insertOne).toHaveBeenCalledTimes(1);
    expect(insertOne.mock.calls[0][0]).toEqual({
      email, tool: 'search', customerId: '1234567890', resource: 'campaign', ok: true,
      durationMs: expect.any(Number), timestamp: expect.any(Date),
    });
  });

  it('shows safe errors and hides the rest', async () => {
    const args = { customer_id: '1', resource: 'campaign', fields: ['campaign.nope'] };
    searchAds.mockRejectedValueOnce(new AdsReadError('Unrecognized field campaign.nope'));
    expect(await call('search', args)).toMatchObject({ isError: true, content: [{ text: 'Unrecognized field campaign.nope' }] });
    expect(insertOne.mock.calls[0][0].ok).toBe(false);
    searchAds.mockRejectedValueOnce(new Error('mongodb://secret'));
    expect(await call('search', args)).toMatchObject({
      isError: true, content: [{ text: 'Something went wrong reading Google Ads.' }],
    });
  });

  it('still answers when logging fails', async () => {
    insertOne.mockRejectedValue(new Error('down'));
    listAccounts.mockResolvedValue([]);
    expect((await call('list_accounts')).isError).toBeFalsy();
  });
});
