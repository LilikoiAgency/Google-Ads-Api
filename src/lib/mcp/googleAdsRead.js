// Read-only Google Ads access for the MCP connector. Nothing here may call a mutate method.
import { GoogleAdsApi } from 'google-ads-api';
import { OAuth2Client } from 'google-auth-library';
import { getCredentials } from '../dbFunctions';
import { getCached, setCached } from '../serverCache';

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 1000;

const API_VERSION = 'v26';
const HOUR_MS = 60 * 60 * 1000;
const RESOURCE_PATTERN = /^[a-z][a-z0-9_]*$/;
const FIELD_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

// These can hold people's names or contact details.
const BLOCKED_RESOURCES = new Set([
  'lead_form_submission_data',
  'local_services_lead',
  'local_services_lead_conversation',
  'local_services_employee',
]);

/** An error whose message is safe to show to the AI client. */
export class AdsReadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AdsReadError';
  }
}

const digitsOnly = (id) => String(id ?? '').replace(/\D/g, '');

function assertResource(resource) {
  if (!RESOURCE_PATTERN.test(resource || '')) {
    throw new AdsReadError(`"${resource}" is not a valid resource name. Use a name such as "campaign".`);
  }
  if (BLOCKED_RESOURCES.has(resource)) {
    throw new AdsReadError(`"${resource}" is not available here because it can contain people's names or contact details.`);
  }
}

function toSafeError(err) {
  if (err instanceof AdsReadError) return err;
  const messages = Array.isArray(err?.errors) ? err.errors.map((e) => e?.message).filter(Boolean) : [];
  if (messages.length) return new AdsReadError(`Google Ads error: ${messages.join(' ')}`);
  console.error('[mcp] Google Ads request failed:', err?.message || err);
  return new AdsReadError('Google Ads could not be reached. Try again shortly.');
}

export function buildQuery({ resource, fields, conditions = [], orderings = [], limit = DEFAULT_LIMIT }) {
  assertResource(resource);
  if (!Array.isArray(fields) || fields.length === 0) throw new AdsReadError('Choose at least one field.');
  for (const field of fields) {
    if (!FIELD_PATTERN.test(field)) {
      throw new AdsReadError(`"${field}" is not a valid field. Use full names such as "campaign.id"; wildcards are not supported.`);
    }
    assertResource(field.split('.')[0]);
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new AdsReadError(`limit must be a whole number from 1 to ${MAX_LIMIT}.`);
  }

  return [
    `SELECT ${fields.join(', ')} FROM ${resource}`,
    conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    orderings.length ? `ORDER BY ${orderings.join(', ')}` : '',
    // One extra row shows whether more exist.
    `LIMIT ${limit + 1}`,
    'PARAMETERS omit_unselected_resource_names=true',
  ].filter(Boolean).join(' ');
}

const toCamel = (name) => name.replace(/_([a-z0-9])/g, (_, char) => char.toUpperCase());
const toSnake = (name) => name.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);

/** Google sends large numbers as text. Convert amounts only, so IDs and keywords like "2024" stay as they are. */
function tidyValue(name, value) {
  if (Array.isArray(value)) return value.map((item) => tidyValue(name, item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [toSnake(key), tidyValue(toSnake(key), v)]));
  }
  const isAmount = name.startsWith('metrics.') || name.endsWith('_micros');
  return isAmount && typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : value;
}

/** Takes a raw Google row (see disable_parsing below) and returns only the requested fields. */
export function formatRow(row, fields) {
  return Object.fromEntries(fields.map((field) => {
    const value = field.split('.').reduce((node, key) => node?.[toCamel(key)], row) ?? null;
    return [field, tidyValue(field, value)];
  }));
}

async function getCustomer(customerId) {
  const credentials = await getCredentials();
  const managerId = digitsOnly(credentials.customer_id);
  const client = new GoogleAdsApi({
    client_id: credentials.client_id,
    client_secret: credentials.client_secret,
    developer_token: credentials.developer_token,
    // Raw rows keep names such as "ENABLED"; the library's parser turns them into numbers.
    disable_parsing: true,
  });
  return client.Customer({
    customer_id: customerId || managerId,
    refresh_token: credentials.refresh_token,
    login_customer_id: managerId,
  });
}

export async function listAccounts() {
  const cacheKey = 'mcp:accounts:v1';
  const cached = await getCached(cacheKey);
  if (cached) return cached;

  try {
    const manager = await getCustomer();
    const rows = await manager.query(`
      SELECT customer_client.id, customer_client.descriptive_name,
        customer_client.currency_code, customer_client.time_zone
      FROM customer_client
      WHERE customer_client.status = 'ENABLED' AND customer_client.manager = FALSE
      ORDER BY customer_client.descriptive_name
    `);
    const byId = new Map(rows.map(({ customerClient: c }) => [String(c.id), {
      id: String(c.id),
      name: c.descriptiveName || '(no name)',
      currency: c.currencyCode || null,
      timeZone: c.timeZone || null,
    }]));
    const accounts = [...byId.values()];
    await setCached(cacheKey, accounts, HOUR_MS);
    return accounts;
  } catch (err) {
    throw toSafeError(err);
  }
}

export async function searchAds({ customerId, ...queryArgs }) {
  const gaql = buildQuery(queryArgs);
  const id = digitsOnly(customerId);
  const accounts = await listAccounts();
  if (!accounts.some((account) => account.id === id)) {
    throw new AdsReadError(`Account ${customerId} is not an active Lilikoi client account. Use list_accounts to find the right ID.`);
  }

  try {
    const customer = await getCustomer(id);
    const found = await customer.query(gaql);
    const limit = queryArgs.limit ?? DEFAULT_LIMIT;
    const rows = found.slice(0, limit).map((row) => formatRow(row, queryArgs.fields));
    return { rows, rowCount: rows.length, truncated: found.length > limit };
  } catch (err) {
    throw toSafeError(err);
  }
}

async function searchFieldCatalog(query, headers) {
  const results = [];
  let pageToken;
  do {
    const res = await fetch(`https://googleads.googleapis.com/${API_VERSION}/googleAdsFields:search`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, ...(pageToken ? { pageToken } : {}) }),
      cache: 'no-store',
    });
    const body = await res.json();
    if (!res.ok) throw new Error(`field lookup failed (${res.status}): ${body?.error?.message || ''}`);
    results.push(...(body.results || []));
    pageToken = body.nextPageToken;
  } while (pageToken);
  return results;
}

export async function getResourceFields(resource) {
  assertResource(resource);
  const cacheKey = `mcp:fields:${API_VERSION}:${resource}`;
  const cached = await getCached(cacheKey);
  if (cached) return cached;

  try {
    const credentials = await getCredentials();
    const auth = new OAuth2Client(credentials.client_id, credentials.client_secret);
    auth.setCredentials({ refresh_token: credentials.refresh_token });
    const { token } = await auth.getAccessToken();
    const headers = {
      Authorization: `Bearer ${token}`,
      'developer-token': credentials.developer_token,
      'Content-Type': 'application/json',
    };

    const found = (await Promise.all([
      searchFieldCatalog(`SELECT name, selectable, filterable, sortable WHERE name LIKE '${resource}.%' AND category = 'ATTRIBUTE'`, headers),
      searchFieldCatalog(`SELECT name, selectable, filterable, sortable WHERE selectable_with CONTAINS ANY('${resource}')`, headers),
    ])).flat();
    if (found.length === 0) throw new AdsReadError(`No Google Ads resource is called "${resource}".`);

    const namesWith = (flag) => [...new Set(found.filter((f) => f[flag]).map((f) => f.name))].sort();
    const result = {
      resource,
      selectable: namesWith('selectable'),
      filterable: namesWith('filterable'),
      sortable: namesWith('sortable'),
    };
    await setCached(cacheKey, result, 24 * HOUR_MS);
    return result;
  } catch (err) {
    throw toSafeError(err);
  }
}
