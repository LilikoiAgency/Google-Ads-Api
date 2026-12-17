// Read-only Google Analytics access for the MCP connector.
import { google } from 'googleapis';
import { getGa4Auth, listProperties } from '../ga4Client';
import { mapGa4Error } from '../ga4Errors';
import { getCached, setCached } from '../serverCache';
import { ReadError } from './readError';

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 1000;
export const TEXT_MATCHES = {
  equals: 'EXACT', contains: 'CONTAINS', begins_with: 'BEGINS_WITH', ends_with: 'ENDS_WITH', regex: 'PARTIAL_REGEXP',
};
export const NUMBER_MATCHES = {
  equals: 'EQUAL', gt: 'GREATER_THAN', gte: 'GREATER_THAN_OR_EQUAL', lt: 'LESS_THAN', lte: 'LESS_THAN_OR_EQUAL',
};

const MINUTE_MS = 60 * 1000;

function toSafeError(err) {
  if (err instanceof ReadError) return err;
  const { error, message } = mapGa4Error(err, 'mcp/ga4');
  const isBadRequest = Number(err?.code ?? err?.status) === 400 && !/invalid_grant/i.test(message);
  if (isBadRequest || error === 'no_access') return new ReadError(`Google Analytics error: ${message}`);
  if (error === 'quota') return new ReadError('This property has used up its Google Analytics quota for now. Try again later.');
  return new ReadError('Google Analytics could not be reached. Try again shortly.');
}

const dataApi = () => google.analyticsdata({ version: 'v1beta', auth: getGa4Auth() });

export async function listGa4Properties() {
  const cacheKey = 'mcp:ga4-properties:v1';
  const cached = await getCached(cacheKey);
  if (cached) return cached;
  try {
    const properties = await listProperties();
    await setCached(cacheKey, properties, 10 * MINUTE_MS);
    return properties;
  } catch (err) {
    throw toSafeError(err);
  }
}

async function requireProperty(propertyId) {
  const id = `properties/${String(propertyId ?? '').replace(/^properties\//, '')}`;
  const properties = await listGa4Properties();
  if (!properties.some((property) => property.id === id)) {
    throw new ReadError(`Property ${propertyId} is not available. Use ga4_list_properties to find the right ID. If the client is missing there, they still need to give Lilikoi access in Google Analytics.`);
  }
  return id;
}

export async function getGa4Fields({ propertyId, search }) {
  const property = await requireProperty(propertyId);
  const cacheKey = `mcp:ga4-fields:v1:${property}`;
  let fields = await getCached(cacheKey);
  if (!fields) {
    try {
      const { data } = await dataApi().properties.getMetadata({ name: `${property}/metadata` });
      const tidy = (item) => ({
        name: item.apiName,
        label: item.uiName,
        description: item.description,
        ...(item.customDefinition ? { custom: true } : {}),
      });
      fields = { dimensions: (data.dimensions || []).map(tidy), metrics: (data.metrics || []).map(tidy) };
    } catch (err) {
      throw toSafeError(err);
    }
    await setCached(cacheKey, fields, 60 * MINUTE_MS);
  }

  // The full list is long, so descriptions are only sent for a narrowed one.
  const term = search?.trim().toLowerCase();
  const pick = (items) => (term
    ? items.filter((item) => `${item.name} ${item.label} ${item.description}`.toLowerCase().includes(term))
    : items.map(({ description, ...rest }) => rest));
  return { property, dimensions: pick(fields.dimensions), metrics: pick(fields.metrics) };
}

const allOf = (expressions) => (expressions.length ? { andGroup: { expressions } } : undefined);

export function buildReportBody({
  startDate, endDate, metrics, dimensions = [], dimensionFilters = [], metricFilters = [], orderBy, limit = DEFAULT_LIMIT,
}) {
  const sort = orderBy || (dimensions.length ? { field: metrics[0], descending: true } : null);
  if (sort && !metrics.includes(sort.field) && !dimensions.includes(sort.field)) {
    throw new ReadError(`Can't sort by "${sort.field}" because it isn't one of the chosen metrics or dimensions.`);
  }
  return {
    dateRanges: [{ startDate, endDate }],
    metrics: metrics.map((name) => ({ name })),
    dimensions: dimensions.map((name) => ({ name })),
    dimensionFilter: allOf(dimensionFilters.map(({ field, match, value, exclude }) => {
      const filter = { filter: { fieldName: field, stringFilter: { matchType: TEXT_MATCHES[match], value } } };
      return exclude ? { notExpression: filter } : filter;
    })),
    metricFilter: allOf(metricFilters.map(({ field, match, value }) => ({
      filter: { fieldName: field, numericFilter: { operation: NUMBER_MATCHES[match], value: { doubleValue: value } } },
    }))),
    orderBys: sort ? [{
      desc: sort.descending ?? false,
      ...(metrics.includes(sort.field) ? { metric: { metricName: sort.field } } : { dimension: { dimensionName: sort.field } }),
    }] : undefined,
    metricAggregations: ['TOTAL'],
    limit: String(limit),
  };
}

export function formatReport(data, { metrics, dimensions = [] }) {
  const readMetrics = (row) => metrics.map((name, i) => [name, Number(row?.metricValues?.[i]?.value ?? 0)]);
  const rows = (data.rows || []).map((row) => Object.fromEntries([
    ...dimensions.map((name, i) => [name, row.dimensionValues?.[i]?.value ?? null]),
    ...readMetrics(row),
  ]));
  const totalRows = data.rowCount || 0;
  const meta = data.metadata || {};
  const warnings = [
    meta.subjectToThresholding && 'Google hid some small groups to protect privacy, so counts may be low.',
    meta.dataLossFromOtherRow && 'Some rows were combined into "(other)" because there were too many.',
    meta.samplingMetadatas?.length && 'These numbers are estimates based on a sample.',
  ].filter(Boolean);
  return {
    rows,
    rowCount: rows.length,
    totalRows,
    truncated: totalRows > rows.length,
    totals: Object.fromEntries(readMetrics(data.totals?.[0])),
    currency: meta.currencyCode || null,
    timeZone: meta.timeZone || null,
    ...(warnings.length ? { warnings } : {}),
  };
}

export async function runGa4Report({ propertyId, ...query }) {
  const requestBody = buildReportBody(query);
  const property = await requireProperty(propertyId);
  try {
    const { data } = await dataApi().properties.runReport({ property, requestBody });
    return formatReport(data, query);
  } catch (err) {
    throw toSafeError(err);
  }
}
