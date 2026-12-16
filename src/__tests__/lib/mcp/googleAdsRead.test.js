import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { query, customer } = vi.hoisted(() => {
  const query = vi.fn();
  return { query, customer: vi.fn(() => ({ query })) };
});

vi.mock('google-ads-api', () => {
  return { GoogleAdsApi: vi.fn(function () { this.Customer = customer; }) };
});
vi.mock('google-auth-library', () => ({
  OAuth2Client: vi.fn(function () {
    this.setCredentials = vi.fn();
    this.getAccessToken = vi.fn(async () => ({ token: 'google-token' }));
  }),
}));
vi.mock('@/lib/dbFunctions', () => ({
  getCredentials: vi.fn(async () => ({
    client_id: 'c', client_secret: 's', developer_token: 'd', refresh_token: 'r', customer_id: '111-222-3333',
  })),
}));
vi.mock('@/lib/serverCache', () => ({ getCached: vi.fn(), setCached: vi.fn() }));

const { getCached, setCached } = await import('@/lib/serverCache');
const { AdsReadError, buildQuery, formatRow, getResourceFields, listAccounts, searchAds } =
  await import('@/lib/mcp/googleAdsRead');

const ACCOUNTS = [{ id: '1234567890', name: 'Acme', currency: 'USD', timeZone: 'Pacific/Honolulu' }];

beforeEach(() => {
  vi.clearAllMocks();
  query.mockReset();
  getCached.mockImplementation(async (key) => (key === 'mcp:accounts:v1' ? ACCOUNTS : null));
});
afterEach(() => vi.unstubAllGlobals());

describe('buildQuery', () => {
  it('builds GAQL and asks for one extra row', () => {
    expect(buildQuery({
      resource: 'campaign', fields: ['campaign.name', 'metrics.clicks'],
      conditions: ['segments.date DURING LAST_30_DAYS', 'metrics.clicks > 0'],
      orderings: ['metrics.clicks DESC'], limit: 10,
    })).toBe('SELECT campaign.name, metrics.clicks FROM campaign WHERE segments.date DURING LAST_30_DAYS AND metrics.clicks > 0 ORDER BY metrics.clicks DESC LIMIT 11 PARAMETERS omit_unselected_resource_names=true');
  });

  it('defaults to 100 rows', () => {
    expect(buildQuery({ resource: 'campaign', fields: ['campaign.id'] })).toContain('FROM campaign LIMIT 101 ');
  });

  it.each(['lead_form_submission_data', 'local_services_lead', 'local_services_lead_conversation', 'local_services_employee'])('blocks %s', (resource) => {
    expect(() => buildQuery({ resource, fields: [`${resource}.id`] })).toThrow(AdsReadError);
    expect(() => buildQuery({ resource: 'campaign', fields: [`${resource}.id`] })).toThrow(AdsReadError);
  });

  it.each([
    [{ resource: 'campaign; x', fields: ['campaign.id'] }],
    [{ resource: 'campaign', fields: ['campaign.*'] }],
    [{ resource: 'campaign', fields: ['campaign.id FROM lead_form_submission_data'] }],
    [{ resource: 'campaign', fields: [] }],
    [{ resource: 'campaign', fields: ['campaign.id'], limit: 1001 }],
    [{ resource: 'campaign', fields: ['campaign.id'], limit: 0 }],
  ])('rejects invalid input %j', (args) => {
    expect(() => buildQuery(args)).toThrow(AdsReadError);
  });
});

describe('formatRow', () => {
  it('flattens rows, keeps names and zeroes, and turns numbers sent as text into numbers', () => {
    expect(formatRow(
      { campaign: { id: '99', status: 'ENABLED' }, campaignBudget: { amountMicros: '5000000' },
        metrics: { clicks: '0', costMicros: '1500000', ctr: 0.5, videoQuartileP25Rate: 0.1 },
        adGroupCriterion: { keyword: { text: '2024' } } },
      ['campaign.id', 'campaign.status', 'campaign_budget.amount_micros', 'metrics.clicks', 'metrics.cost_micros',
        'metrics.ctr', 'metrics.video_quartile_p25_rate', 'ad_group_criterion.keyword.text', 'campaign.name'],
    )).toEqual({
      'campaign.id': '99', 'campaign.status': 'ENABLED', 'campaign_budget.amount_micros': 5000000, 'metrics.clicks': 0,
      'metrics.cost_micros': 1500000, 'metrics.ctr': 0.5, 'metrics.video_quartile_p25_rate': 0.1,
      'ad_group_criterion.keyword.text': '2024', 'campaign.name': null,
    });
  });

  it('keeps names inside lists', () => {
    const field = 'ad_group_ad.ad.responsive_search_ad.headlines';
    expect(formatRow(
      { adGroupAd: { ad: { responsiveSearchAd: { headlines: [{ text: 'Hi', assetPerformanceLabel: 'LOW', pinnedField: 'HEADLINE_1' }] } } } },
      [field],
    )).toEqual({ [field]: [{ text: 'Hi', asset_performance_label: 'LOW', pinned_field: 'HEADLINE_1' }] });
  });
});

describe('listAccounts', () => {
  it('reads active client accounts at every level and caches them', async () => {
    getCached.mockResolvedValue(null);
    query.mockResolvedValueOnce([{ customerClient: {
      id: '1234567890', descriptiveName: 'Acme', currencyCode: 'USD', timeZone: 'Pacific/Honolulu',
    } }]);
    expect(await listAccounts()).toEqual(ACCOUNTS);
    const gaql = query.mock.calls[0][0];
    expect(gaql).toContain("customer_client.status = 'ENABLED'");
    expect(gaql).toContain('customer_client.manager = FALSE');
    expect(gaql).not.toContain('customer_client.level');
    expect(customer).toHaveBeenCalledWith({ customer_id: '1112223333', refresh_token: 'r', login_customer_id: '1112223333' });
    expect(setCached).toHaveBeenCalledWith('mcp:accounts:v1', ACCOUNTS, 60 * 60 * 1000);
  });
});

describe('searchAds', () => {
  const base = { customerId: '1234567890', resource: 'campaign', fields: ['campaign.id'] };

  it('accepts a hyphenated ID', async () => {
    query.mockResolvedValueOnce([{ campaign: { id: 1 } }]);
    expect(await searchAds({ ...base, customerId: '123-456-7890' }))
      .toEqual({ rows: [{ 'campaign.id': 1 }], rowCount: 1, truncated: false });
    expect(customer).toHaveBeenCalledWith({ customer_id: '1234567890', refresh_token: 'r', login_customer_id: '1112223333' });
  });

  it('flags truncation', async () => {
    query.mockResolvedValueOnce([{ campaign: { id: 1 } }, { campaign: { id: 2 } }]);
    expect(await searchAds({ ...base, limit: 1 }))
      .toEqual({ rows: [{ 'campaign.id': 1 }], rowCount: 1, truncated: true });
  });

  it('refuses accounts outside the manager account', async () => {
    await expect(searchAds({ ...base, customerId: '9999999999' })).rejects.toThrow(/list_accounts/);
    expect(query).not.toHaveBeenCalled();
  });

  it('passes on Google query errors', async () => {
    query.mockRejectedValueOnce({ errors: [{ message: "Unrecognized field in the query: 'campaign.nope'." }] });
    await expect(searchAds({ ...base, fields: ['campaign.nope'] })).rejects.toThrow(/campaign\.nope/);
  });

  it('hides errors without a Google errors list', async () => {
    query.mockRejectedValueOnce(new Error('invalid_grant secret-detail'));
    const err = await searchAds(base).catch((e) => e);
    expect(err).toBeInstanceOf(AdsReadError);
    expect(err.message).not.toContain('secret-detail');
  });
});

describe('getResourceFields', () => {
  const reply = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });

  it('merges, splits and sorts fields, following pages', async () => {
    const fetchMock = vi.fn(async (_url, init) => {
      const { query: q, pageToken } = JSON.parse(init.body);
      if (q.includes("LIKE 'campaign.%'")) {
        return reply({ results: [
          { name: 'campaign.name', selectable: true, filterable: true, sortable: true },
          { name: 'campaign.id', selectable: true, filterable: true, sortable: false },
        ] });
      }
      if (!pageToken) return reply({ results: [{ name: 'metrics.clicks', selectable: true, filterable: true, sortable: true }], nextPageToken: 'p2' });
      return reply({ results: [{ name: 'segments.date', selectable: true, filterable: false, sortable: false }] });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await getResourceFields('campaign');
    expect(result).toEqual({
      resource: 'campaign',
      selectable: ['campaign.id', 'campaign.name', 'metrics.clicks', 'segments.date'],
      filterable: ['campaign.id', 'campaign.name', 'metrics.clicks'],
      sortable: ['campaign.name', 'metrics.clicks'],
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0][0]).toBe('https://googleads.googleapis.com/v26/googleAdsFields:search');
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ Authorization: 'Bearer google-token', 'developer-token': 'd' });
    expect(setCached).toHaveBeenCalledWith('mcp:fields:v26:campaign', result, 24 * 60 * 60 * 1000);
  });

  it('uses the cache', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    getCached.mockResolvedValue({ resource: 'campaign' });
    expect(await getResourceFields('campaign')).toEqual({ resource: 'campaign' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["campaign'x", 'lead_form_submission_data'])('rejects %s without calling Google', async (resource) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(getResourceFields(resource)).rejects.toThrow(AdsReadError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports an unknown resource instead of caching nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({})));
    await expect(getResourceFields('campain')).rejects.toThrow(/campain/);
    expect(setCached).not.toHaveBeenCalled();
  });

  it('hides upstream failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({ error: { message: 'secret-detail' } }, false)));
    const err = await getResourceFields('campaign').catch((e) => e);
    expect(err).toBeInstanceOf(AdsReadError);
    expect(err.message).not.toContain('secret-detail');
  });
});
