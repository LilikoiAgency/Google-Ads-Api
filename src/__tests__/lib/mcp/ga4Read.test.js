import { beforeEach, describe, expect, it, vi } from 'vitest';

const { runReport, getMetadata } = vi.hoisted(() => ({ runReport: vi.fn(), getMetadata: vi.fn() }));
vi.mock('googleapis', () => ({ google: { analyticsdata: () => ({ properties: { runReport, getMetadata } }) } }));
vi.mock('@/lib/ga4Client', () => ({ getGa4Auth: vi.fn(), listProperties: vi.fn() }));
vi.mock('@/lib/serverCache', () => ({ getCached: vi.fn(), setCached: vi.fn() }));

const { listProperties } = await import('@/lib/ga4Client');
const { getGa4Fields, runGa4Report } = await import('@/lib/mcp/ga4Read');

const base = { propertyId: '1', startDate: '2026-10-01', endDate: '2026-10-31', metrics: ['sessions'] };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  listProperties.mockResolvedValue([{ id: 'properties/1', name: 'Acme', account: 'Acme' }]);
});

describe('runGa4Report', () => {
  it('builds the request and returns numbers, totals and warnings', async () => {
    runReport.mockResolvedValue({ data: {
      rows: [{ dimensionValues: [{ value: 'Organic Search' }], metricValues: [{ value: '12' }] }],
      totals: [{ metricValues: [{ value: '40' }] }],
      rowCount: 3,
      metadata: { currencyCode: 'USD', timeZone: 'Pacific/Honolulu', subjectToThresholding: true },
    } });
    const result = await runGa4Report({
      ...base, dimensions: ['sessionDefaultChannelGroup'], limit: 1,
      dimensionFilters: [{ field: 'country', match: 'equals', value: 'Canada', exclude: true }],
      metricFilters: [{ field: 'sessions', match: 'gt', value: 5 }],
    });
    expect(result).toEqual({
      rows: [{ sessionDefaultChannelGroup: 'Organic Search', sessions: 12 }],
      rowCount: 1, totalRows: 3, truncated: true, totals: { sessions: 40 },
      currency: 'USD', timeZone: 'Pacific/Honolulu', warnings: [expect.stringContaining('privacy')],
    });
    const { property, requestBody } = runReport.mock.calls[0][0];
    expect(property).toBe('properties/1');
    expect(requestBody).toMatchObject({
      dimensionFilter: { andGroup: { expressions: [
        { notExpression: { filter: { fieldName: 'country', stringFilter: { matchType: 'EXACT', value: 'Canada' } } } },
      ] } },
      metricFilter: { andGroup: { expressions: [
        { filter: { fieldName: 'sessions', numericFilter: { operation: 'GREATER_THAN', value: { doubleValue: 5 } } } },
      ] } },
      orderBys: [{ desc: true, metric: { metricName: 'sessions' } }],
      limit: '1',
    });
  });

  it('returns zero totals when there is no data', async () => {
    runReport.mockResolvedValue({ data: {} });
    expect(await runGa4Report(base)).toMatchObject({ rows: [], truncated: false, totals: { sessions: 0 } });
  });

  it('refuses unknown properties and sort fields without asking Google', async () => {
    await expect(runGa4Report({ ...base, propertyId: '2' })).rejects.toThrow('ga4_list_properties');
    await expect(runGa4Report({ ...base, orderBy: { field: 'nope' } })).rejects.toThrow("Can't sort");
    expect(runReport).not.toHaveBeenCalled();
  });

  it('shows Google field errors and hides setup errors', async () => {
    runReport.mockRejectedValueOnce(Object.assign(new Error('Field nope is not a valid metric.'), { code: 400 }));
    await expect(runGa4Report(base)).rejects.toThrow('Field nope is not a valid metric.');
    runReport.mockRejectedValueOnce(new Error('GA4_SA_KEY is not valid JSON'));
    await expect(runGa4Report(base)).rejects.toThrow('Google Analytics could not be reached.');
  });
});

it('lists fields briefly, and with descriptions when searching', async () => {
  getMetadata.mockResolvedValue({ data: {
    dimensions: [
      { apiName: 'landingPage', uiName: 'Landing page', description: 'First page.' },
      { apiName: 'city', uiName: 'City', description: 'Town.' },
    ],
    metrics: [{ apiName: 'keyEvents:quote', uiName: 'Quote', description: 'Quotes.', customDefinition: true }],
  } });
  const all = await getGa4Fields({ propertyId: 'properties/1' });
  expect(all.dimensions).toEqual([{ name: 'landingPage', label: 'Landing page' }, { name: 'city', label: 'City' }]);
  expect(all.metrics).toEqual([{ name: 'keyEvents:quote', label: 'Quote', custom: true }]);
  const some = await getGa4Fields({ propertyId: 'properties/1', search: 'Landing' });
  expect(some).toMatchObject({ dimensions: [{ name: 'landingPage', description: 'First page.' }], metrics: [] });
});
