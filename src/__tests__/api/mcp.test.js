import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { insertOne } = vi.hoisted(() => ({ insertOne: vi.fn() }));
vi.mock('@/lib/mongoose', () => ({
  default: async () => ({ db: () => ({ collection: () => ({ createIndex: vi.fn(async () => {}), insertOne }) }) }),
}));
vi.mock('@/lib/mcp/googleAdsRead', async () => ({
  ...(await vi.importActual('@/lib/mcp/googleAdsRead')),
  listAccounts: vi.fn(), getResourceFields: vi.fn(), searchAds: vi.fn(),
}));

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
  it('offers exactly three read-only tools', async () => {
    const { result } = await (await POST(rpc('tools/list'))).json();
    expect(result.tools.map((t) => t.name).sort()).toEqual(['get_resource_fields', 'list_accounts', 'search']);
    expect(result.tools.every((t) => t.annotations.readOnlyHint === true)).toBe(true);
  });

  it('shows the Lilikoi name and icon', async () => {
    const { result } = await (await POST(rpc('initialize', {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' },
    }))).json();
    expect(result.serverInfo).toMatchObject({ title: 'Lilikoi Google Ads', websiteUrl: 'https://app.test' });
    expect(result.serverInfo.icons.map((icon) => icon.src)).toEqual([
      'https://app.test/apple-touch-icon.png', 'https://app.test/lilikoi-icon.svg',
    ]);
  });

  it('explains money, conversions and dates', async () => {
    const { result } = await (await POST(rpc('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' },
    }))).json();
    for (const text of ['_micros', 'average_cost', 'average_cpc', 'average_cpe', 'trueview_average_cpv', 'active_view_cpm', 'cost_per_', 'conversions_value', 'metrics.conversions', 'metrics.all_conversions', 'DURING LAST_30_DAYS', 'currenc', 'truncated']) {
      expect(result.instructions).toContain(text);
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
