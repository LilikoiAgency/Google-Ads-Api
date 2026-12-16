// The read-only tools offered to AI clients. Do not add a tool here that changes an account.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import dbConnect from '../mongoose';
import { AdsReadError, DEFAULT_LIMIT, MAX_LIMIT, getResourceFields, listAccounts, searchAds } from './googleAdsRead';
import { getOAuthConfig } from './oauth';

const LOG_TTL_SECONDS = 90 * 24 * 60 * 60;

const RULES = `- Money: every field ending in _micros is in millionths of the account's currency. So are the average-cost and cost-per metrics, even though their names don't say so: average_cost, average_cpc, average_cpe, average_cpm, trueview_average_cpv, active_view_cpm and everything starting with cost_per_. Divide these by 1,000,000 before showing them. Conversion values such as metrics.conversions_value are already in normal currency units.
- Conversions: use metrics.conversions by default; it matches the "Conversions" column in Google Ads. The Lilikoi dashboard uses metrics.all_conversions, so always say which one you used.
- Past dates: do not filter on status when reporting a past date range. Status is the current status, so paused or removed campaigns would drop out and totals would be too low.
- Currencies: never add up amounts from accounts with different currencies.
- Dates: use YYYY-MM-DD with both a start and an end, or a range such as segments.date DURING LAST_30_DAYS. Each account uses its own time zone.
- If a result has truncated: true, more rows exist. Say so, and do not present totals from it as complete.`;

const INSTRUCTIONS = `Read-only Google Ads data for Lilikoi Agency's client accounts. Nothing here can change an account.

1. If you don't know the account ID, call list_accounts.
2. If you aren't sure of a field name, call get_resource_fields. Don't guess.
3. Call search.

${RULES}`;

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
    title: 'Lilikoi Google Ads',
    version: '1.0.0',
    websiteUrl: issuer,
    icons: [
      { src: `${issuer}/apple-touch-icon.png`, mimeType: 'image/png', sizes: ['180x180'] },
      { src: `${issuer}/lilikoi-icon.svg`, mimeType: 'image/svg+xml', sizes: ['any'] },
    ],
  }, { instructions: INSTRUCTIONS });

  const addTool = (name, { title, description, inputSchema }, read) => {
    const annotations = { title, readOnlyHint: true };
    server.registerTool(name, { title, description, inputSchema, annotations }, async (args) => {
      const startedAt = Date.now();
      let ok = false;
      try {
        const data = await read(args);
        ok = true;
        return { content: [{ type: 'text', text: JSON.stringify(data) }] };
      } catch (err) {
        const safe = err instanceof AdsReadError;
        if (!safe) console.error(`[mcp] ${name} failed:`, err?.message || err);
        return {
          isError: true,
          content: [{ type: 'text', text: safe ? err.message : 'Something went wrong reading Google Ads.' }],
        };
      } finally {
        await logCall({
          email,
          tool: name,
          customerId: args.customer_id?.replace(/\D/g, '') || null,
          resource: args.resource || null,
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
    description: `Reads metrics and settings from one client account.\n\n${RULES}`,
    inputSchema: {
      customer_id: z.string().describe('The account ID from list_accounts.'),
      resource: z.string().describe('The resource to read, such as "campaign".'),
      fields: z.array(z.string()).describe('Full field names, such as ["campaign.name", "metrics.clicks"]. No wildcards.'),
      conditions: z.array(z.string()).optional().describe('Filters, all of which must match, such as ["segments.date DURING LAST_30_DAYS"].'),
      orderings: z.array(z.string()).optional().describe('Sort order, such as ["metrics.clicks DESC"].'),
      limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe(`Most rows to return. Default ${DEFAULT_LIMIT}, maximum ${MAX_LIMIT}.`),
    },
  }, ({ customer_id: customerId, ...query }) => searchAds({ customerId, ...query }));

  return server;
}
