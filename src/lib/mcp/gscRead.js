// Read-only Search Console access for the MCP connector.
import { getSearchConsole, inspectUrls, listSitemaps } from '../gscClient';
import { mapGscError } from '../gscErrors';
import { getCached, setCached } from '../serverCache';
import { ReadError } from './readError';

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 1000;
export const MAX_URLS = 10;
export const METRICS = ['clicks', 'impressions', 'ctr', 'position'];

// The most rows Google returns for one request.
const SOURCE_LIMIT = 25000;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const READABLE = new Set(['siteOwner', 'siteFullUser', 'siteRestrictedUser']);

const COMPARE = {
  gt: (a, b) => a > b,
  gte: (a, b) => a >= b,
  lt: (a, b) => a < b,
  lte: (a, b) => a <= b,
};

function toSafeError(err) {
  if (err instanceof ReadError) return err;
  const { error, message } = mapGscError(err, 'mcp/gsc');
  if (error === 'gsc_not_connected') return new ReadError('The Search Console connection expired. Someone needs to reconnect it in the Lilikoi dashboard.');
  if (error === 'quota') return new ReadError('The Search Console quota is used up for now. Try again later.');
  if (error === 'bad_params' || error === 'no_access') return new ReadError(`Search Console error: ${message}`);
  return new ReadError('Search Console could not be reached. Try again shortly.');
}

async function connect() {
  const sc = await getSearchConsole();
  if (!sc) throw new ReadError('Search Console is not connected. Someone needs to connect it in the Lilikoi dashboard.');
  return sc;
}

async function readSites(sc) {
  const cacheKey = 'mcp:gsc-sites:v1';
  const cached = await getCached(cacheKey);
  if (cached) return cached;
  const { data } = await sc.sites.list();
  const sites = (data.siteEntry || [])
    .filter((site) => READABLE.has(site.permissionLevel))
    .map((site) => ({ siteUrl: site.siteUrl, permission: site.permissionLevel }))
    .sort((a, b) => a.siteUrl.localeCompare(b.siteUrl));
  await setCached(cacheKey, sites, 10 * MINUTE_MS);
  return sites;
}

/** Connects, checks the site is one we can read, and makes any error safe to show. */
async function withSite(siteUrl, read) {
  try {
    const sc = await connect();
    const sites = await readSites(sc);
    if (!sites.some((site) => site.siteUrl === siteUrl)) {
      throw new ReadError(`Site "${siteUrl}" is not available. Use gsc_list_sites and copy the siteUrl exactly, including any "sc-domain:" prefix or trailing slash.`);
    }
    return await read(sc);
  } catch (err) {
    throw toSafeError(err);
  }
}

export async function listGscSites() {
  try {
    return await readSites(await connect());
  } catch (err) {
    throw toSafeError(err);
  }
}

const reportsPosition = (searchType) => searchType !== 'discover' && searchType !== 'googleNews';

const readMetrics = (row, searchType) => ({
  clicks: row?.clicks ?? 0,
  impressions: row?.impressions ?? 0,
  ctr: row?.ctr ?? 0,
  position: reportsPosition(searchType) && row?.impressions ? row.position ?? null : null,
});

export function shapeRows(found, { dimensions, searchType = 'web', metricFilters = [], orderBy, limit = DEFAULT_LIMIT }) {
  const sort = orderBy || (dimensions.includes('date') ? { field: 'date' } : { field: 'clicks', descending: true });
  const direction = sort.descending ? -1 : 1;
  const matching = found
    .map((row) => ({
      ...Object.fromEntries(dimensions.map((name, i) => [name, row.keys?.[i] ?? null])),
      ...readMetrics(row, searchType),
    }))
    .filter((row) => metricFilters.every(({ field, match, value }) => row[field] !== null && COMPARE[match](row[field], value)))
    .sort((a, b) => {
      const [x, y] = [a[sort.field], b[sort.field]];
      if (x === y) return 0;
      return (x > y ? 1 : -1) * direction;
    });
  const rows = matching.slice(0, limit);
  return {
    rows,
    rowCount: rows.length,
    matchingRows: matching.length,
    truncated: matching.length > rows.length,
    ...(found.length >= SOURCE_LIMIT ? { sourceCapped: true } : {}),
  };
}

export async function queryGsc({ siteUrl, startDate, endDate, dimensions = [], filters = [], searchType = 'web', ...shape }) {
  const sortField = shape.orderBy?.field;
  if (sortField && !METRICS.includes(sortField) && !dimensions.includes(sortField)) {
    throw new ReadError(`Can't sort by "${sortField}" because it isn't a metric or one of the chosen dimensions.`);
  }

  return withSite(siteUrl, async (sc) => {
    const body = {
      startDate,
      endDate,
      type: searchType,
      // Includes the last few days, like the dashboard.
      dataState: 'all',
      ...(filters.length ? {
        dimensionFilterGroups: [{
          filters: filters.map(({ dimension, match, value }) => ({ dimension, operator: match, expression: value })),
        }],
      } : {}),
    };
    const run = async (extra) => {
      const { data } = await sc.searchanalytics.query({ siteUrl, requestBody: { ...body, ...extra } });
      return data.rows || [];
    };

    // Totals are asked for separately because query rows leave out rare searches.
    const [totals, found] = await Promise.all([
      run({}),
      dimensions.length ? run({ dimensions, rowLimit: SOURCE_LIMIT }) : null,
    ]);
    return {
      totals: readMetrics(totals[0], searchType),
      ...(found ? shapeRows(found, { dimensions, searchType, ...shape }) : {}),
    };
  });
}

export function inspectGscUrls({ siteUrl, urls }) {
  return withSite(siteUrl, async (sc) => {
    // Same cache as /api/gsc/inspect: Google allows about 2,000 checks a day per site.
    const keyOf = (url) => `gsc:v1:inspect:${siteUrl}:${url}`;
    const wanted = [...new Set(urls)];
    const results = new Map();
    for (const url of wanted) {
      const cached = await getCached(keyOf(url));
      if (cached) results.set(url, cached);
    }
    const missing = wanted.filter((url) => !results.has(url));
    for (const result of await inspectUrls(sc, siteUrl, missing)) {
      results.set(result.url, result);
      if (!result.error) await setCached(keyOf(result.url), result, DAY_MS);
    }
    return wanted.map((url) => results.get(url));
  });
}

export const listGscSitemaps = (siteUrl) => withSite(siteUrl, (sc) => listSitemaps(sc, siteUrl));
