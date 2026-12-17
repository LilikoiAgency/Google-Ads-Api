// The read-only tools offered to AI clients. Do not add a tool here that changes an account.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import dbConnect from '../mongoose';
import * as ga4 from './ga4Read';
import { DEFAULT_LIMIT, MAX_LIMIT, getResourceFields, listAccounts, searchAds } from './googleAdsRead';
import * as gsc from './gscRead';
import { getOAuthConfig } from './oauth';
import { ReadError } from './readError';

const LOG_TTL_SECONDS = 90 * 24 * 60 * 60;

// Some AI clients cut instructions and tool descriptions at 2 KB, so each product's
// rules sit on its own tool and every text stays under that.
const ADS_RULES = `- Money: every field ending in _micros is in millionths of the account's currency. So are the average-cost and cost-per metrics, even though their names don't say so: average_cost, average_cpc, average_cpe, average_cpm, trueview_average_cpv, active_view_cpm and everything starting with cost_per_. Divide these by 1,000,000 before showing them. Conversion values such as metrics.conversions_value are already in normal currency units.
- Conversions: use metrics.conversions by default; it matches the "Conversions" column in Google Ads. The Lilikoi dashboard uses metrics.all_conversions, so always say which one you used.
- Past dates: do not filter on status when reporting a past date range. Status is the current status, so paused or removed campaigns would drop out and totals would be too low.
- Currencies: never add up amounts from accounts with different currencies.
- Dates: use YYYY-MM-DD with both a start and an end, or a range such as segments.date DURING LAST_30_DAYS. Each account uses its own time zone.
- If a result has truncated: true, more rows exist. Say so, and do not present totals from it as complete.`;

const GA4_RULES = `- Totals: use the totals in the result. Never add up users across rows, because one person can appear in several.
- Users: use activeUsers; it matches "Users" in Google Analytics and the Lilikoi dashboard.
- Conversions are called keyEvents here. They won't match Google Ads conversions, which are counted and credited differently.
- Channels: use sessionDefaultChannelGroup for traffic by channel.
- Comparing periods: call this once per period, or use yearMonth as a dimension.
- Rates such as engagementRate are fractions: 0.45 means 45%.
- Pass on any warnings in the result. If truncated is true, more rows exist.`;

const GSC_RULES = `- Totals: use the totals in the result. Never add up query rows, because Google leaves out rare searches and the sum comes out too low. Totals follow filters but not metric_filters.
- Filtering by query also leaves out those rare searches, so branded plus non-branded is less than the overall total.
- ctr is a fraction: 0.05 means 5%. A lower position is better; 1 is the top.
- The last 2 to 3 days are incomplete. Data goes back 16 months, and days are in Pacific time.
- Discover and Google News have no query or device dimension and no position.
- searchAppearance can't be combined with other dimensions.
- If truncated is true, more rows match. If sourceCapped is true, only the first 25,000 rows from Google were searched, so some matches may be missing.`;

const INSTRUCTIONS = `Read-only marketing data for Lilikoi Agency's clients. Nothing here can change an account.

- Google Ads (paid): list_accounts, then get_resource_fields if unsure of a field, then search. Fields ending in _micros, and average-cost and cost-per metrics, are in millionths; divide by 1,000,000.
- Google Analytics (website traffic): ga4_list_properties, then ga4_get_fields if unsure of a field, then ga4_run_report.
- Search Console (organic Google search): gsc_list_sites, then gsc_query. Use gsc_inspect_url for a page's index status and gsc_list_sitemaps for sitemaps.

Don't guess IDs or field names. Follow the rules in each tool's description.

Using them together:
- Each product has its own client list. Match clients by name or website, and say so if one is missing from a product.
- Google Ads conversions, Analytics key events and Search Console clicks are counted differently. Show them side by side; never add them together or expect them to match.
- For paid vs. organic, compare search_term_view in Google Ads with the query dimension in Search Console over the same dates.`;

const PERIOD_DATE = /^(\d{4}-\d{2}-\d{2}|today|yesterday|\d{1,4}daysAgo)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const sortSchema = (hint) => z.object({
  field: z.string(),
  descending: z.boolean().optional(),
}).optional().describe(hint);
const limitSchema = (fallback, max) => z.number().int().min(1).max(max).optional()
  .describe(`Most rows to return. Default ${fallback}, maximum ${max}.`);

let indexEnsured = false;

async function logCall(entry) {
  try {
    const client = await dbConnect();
    const collection = client.db('tokensApi').collection('McpCallLog');
    if (!indexEnsured) {
      await collection.createIndex({ timestamp: 1 }, { expireAfterSeconds: LOG_TTL_SECONDS });
      indexEnsured = true;
    }
    await collection.insertOne({ ...entry, timestamp: new Date() });
  } catch (err) {
    console.error('[mcp] could not log call:', err?.message || err);
  }
}

export function createMcpServer({ email }) {
  const { issuer } = getOAuthConfig();
  const server = new McpServer({
    name: 'lilikoi-google-ads',
    title: 'Lilikoi Marketing Data',
    version: '1.1.0',
    websiteUrl: issuer,
    icons: [
      { src: `${issuer}/apple-touch-icon.png`, mimeType: 'image/png', sizes: ['180x180'] },
      { src: `${issuer}/lilikoi-icon.svg`, mimeType: 'image/svg+xml', sizes: ['any'] },
    ],
  }, { instructions: INSTRUCTIONS });

  const addTool = (name, { title, description, inputSchema, product = 'Google Ads' }, read) => {
    const annotations = { title, readOnlyHint: true };
    server.registerTool(name, { title, description, inputSchema, annotations }, async (args) => {
      const startedAt = Date.now();
      let ok = false;
      try {
        const data = await read(args);
        ok = true;
        return { content: [{ type: 'text', text: JSON.stringify(data) }] };
      } catch (err) {
        const safe = err instanceof ReadError;
        if (!safe) console.error(`[mcp] ${name} failed:`, err?.message || err);
        return {
          isError: true,
          content: [{ type: 'text', text: safe ? err.message : `Something went wrong reading ${product}.` }],
        };
      } finally {
        await logCall({
          email,
          tool: name,
          customerId: args.customer_id?.replace(/\D/g, '') || null,
          resource: args.resource || null,
          ...(args.property_id || args.site_url ? { target: args.property_id || args.site_url } : {}),
          ok,
          durationMs: Date.now() - startedAt,
        });
      }
    });
  };

  addTool('list_accounts', {
    title: 'List Google Ads accounts',
    description: 'Lists every active client account with its name, ID, currency and time zone. Use this first to find an account ID.',
    inputSchema: {},
  }, async () => ({ accounts: await listAccounts() }));

  addTool('get_resource_fields', {
    title: 'Look up Google Ads fields',
    description: 'Lists the fields, metrics and segments that can be selected, filtered or sorted for one resource. Use this before search instead of guessing field names.',
    inputSchema: { resource: z.string().describe('A Google Ads resource, such as "campaign", "ad_group", "keyword_view" or "search_term_view".') },
  }, ({ resource }) => getResourceFields(resource));

  addTool('search', {
    title: 'Query Google Ads',
    description: `Reads metrics and settings from one client account.\n\n${ADS_RULES}`,
    inputSchema: {
      customer_id: z.string().describe('The account ID from list_accounts.'),
      resource: z.string().describe('The resource to read, such as "campaign".'),
      fields: z.array(z.string()).describe('Full field names, such as ["campaign.name", "metrics.clicks"]. No wildcards.'),
      conditions: z.array(z.string()).optional().describe('Filters, all of which must match, such as ["segments.date DURING LAST_30_DAYS"].'),
      orderings: z.array(z.string()).optional().describe('Sort order, such as ["metrics.clicks DESC"].'),
      limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe(`Most rows to return. Default ${DEFAULT_LIMIT}, maximum ${MAX_LIMIT}.`),
    },
  }, ({ customer_id: customerId, ...query }) => searchAds({ customerId, ...query }));

  const propertyId = z.string().describe('The property ID from ga4_list_properties, such as "properties/123456789".');
  const siteUrl = z.string().describe('The siteUrl from gsc_list_sites, copied exactly.');

  addTool('ga4_list_properties', {
    product: 'Google Analytics',
    title: 'List Google Analytics properties',
    description: 'Lists every Google Analytics property we can read, with its ID, name and account. A client can have several; if one has no data, it may be an old or side property, so check the others. A client missing here has not given Lilikoi access yet.',
    inputSchema: {},
  }, async () => ({ properties: await ga4.listGa4Properties() }));

  addTool('ga4_get_fields', {
    product: 'Google Analytics',
    title: 'Look up Google Analytics fields',
    description: 'Lists the dimensions and metrics available for one property, including custom ones. Use this before ga4_run_report instead of guessing field names. Add search to narrow the list and see descriptions.',
    inputSchema: {
      property_id: propertyId,
      search: z.string().optional().describe('Only return fields that mention this text, such as "landing" or "revenue".'),
    },
  }, (args) => ga4.getGa4Fields({ propertyId: args.property_id, search: args.search }));

  addTool('ga4_run_report', {
    product: 'Google Analytics',
    title: 'Run a Google Analytics report',
    description: `Reads website traffic and behavior from one property.\n\n${GA4_RULES}`,
    inputSchema: {
      property_id: propertyId,
      start_date: z.string().regex(PERIOD_DATE).describe('YYYY-MM-DD, "today", "yesterday" or "30daysAgo".'),
      end_date: z.string().regex(PERIOD_DATE).describe('Same formats as start_date. Included in the results.'),
      metrics: z.array(z.string()).min(1).max(10).describe('Such as ["sessions", "activeUsers", "keyEvents"].'),
      dimensions: z.array(z.string()).max(9).optional().describe('Breakdowns, such as ["sessionDefaultChannelGroup"]. Leave out for totals only.'),
      dimension_filters: z.array(z.object({
        field: z.string(),
        match: z.enum(Object.keys(ga4.TEXT_MATCHES)),
        value: z.string(),
        exclude: z.boolean().optional().describe('True to remove matches instead of keeping them.'),
      })).optional().describe('Filters on dimensions, all of which must match. Not case-sensitive. For "any of", use regex such as "google|bing".'),
      metric_filters: z.array(z.object({
        field: z.string(),
        match: z.enum(Object.keys(ga4.NUMBER_MATCHES)),
        value: z.number(),
      })).optional().describe('Filters on metrics, all of which must match.'),
      order_by: sortSchema('A chosen metric or dimension to sort by. Default is the first metric, highest first.'),
      limit: limitSchema(ga4.DEFAULT_LIMIT, ga4.MAX_LIMIT),
    },
  }, (args) => ga4.runGa4Report({
    propertyId: args.property_id,
    startDate: args.start_date,
    endDate: args.end_date,
    metrics: args.metrics,
    dimensions: args.dimensions,
    dimensionFilters: args.dimension_filters,
    metricFilters: args.metric_filters,
    orderBy: args.order_by,
    limit: args.limit,
  }));

  addTool('gsc_list_sites', {
    product: 'Search Console',
    title: 'List Search Console sites',
    description: 'Lists every Search Console site we can read. Use this first to find the exact siteUrl.',
    inputSchema: {},
  }, async () => ({ sites: await gsc.listGscSites() }));

  addTool('gsc_query', {
    product: 'Search Console',
    title: 'Query Search Console',
    description: `Reads clicks, impressions, CTR and position in Google search for one site.\n\n${GSC_RULES}`,
    inputSchema: {
      site_url: siteUrl,
      start_date: z.string().regex(DAY).describe('YYYY-MM-DD.'),
      end_date: z.string().regex(DAY).describe('YYYY-MM-DD. Included in the results.'),
      dimensions: z.array(z.enum(['query', 'page', 'country', 'device', 'date', 'searchAppearance'])).optional()
        .describe('Breakdowns, such as ["query"]. Leave out for totals only.'),
      filters: z.array(z.object({
        dimension: z.enum(['query', 'page', 'country', 'device', 'searchAppearance']),
        match: z.enum(['equals', 'notEquals', 'contains', 'notContains', 'includingRegex', 'excludingRegex']),
        value: z.string(),
      })).optional().describe('All must match. Countries are three-letter codes such as "usa". Start a regex with (?i) to ignore case.'),
      metric_filters: z.array(z.object({
        field: z.enum(gsc.METRICS),
        match: z.enum(['gt', 'gte', 'lt', 'lte']),
        value: z.number(),
      })).optional().describe('Filters on the numbers in each row, such as position gte 4 and position lte 10.'),
      search_type: z.enum(['web', 'image', 'video', 'news', 'discover', 'googleNews']).optional().describe('Default "web".'),
      order_by: sortSchema('A metric or chosen dimension to sort by. Default is most clicks first, or oldest first when date is a dimension.'),
      limit: limitSchema(gsc.DEFAULT_LIMIT, gsc.MAX_LIMIT),
    },
  }, (args) => gsc.queryGsc({
    siteUrl: args.site_url,
    startDate: args.start_date,
    endDate: args.end_date,
    dimensions: args.dimensions,
    filters: args.filters,
    metricFilters: args.metric_filters,
    searchType: args.search_type,
    orderBy: args.order_by,
    limit: args.limit,
  }));

  addTool('gsc_inspect_url', {
    product: 'Search Console',
    title: 'Check if pages are indexed',
    description: 'Shows whether Google has indexed each page, when it last crawled it, and which canonical it chose. Results can be up to 24 hours old. Google limits daily checks, so only send pages that matter.',
    inputSchema: {
      site_url: siteUrl,
      urls: z.array(z.string().regex(/^https?:\/\/\S+$/).max(2000)).min(1).max(gsc.MAX_URLS)
        .describe(`1 to ${gsc.MAX_URLS} full page addresses on this site.`),
    },
  }, async (args) => ({ results: await gsc.inspectGscUrls({ siteUrl: args.site_url, urls: args.urls }) }));

  addTool('gsc_list_sitemaps', {
    product: 'Search Console',
    title: 'List sitemaps',
    description: 'Lists the sitemaps submitted for one site, with when Google last read them and any errors or warnings.',
    inputSchema: { site_url: siteUrl },
  }, async (args) => ({ sitemaps: await gsc.listGscSitemaps(args.site_url) }));

  return server;
}
