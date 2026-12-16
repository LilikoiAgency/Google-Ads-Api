# Google Ads MCP Connector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A read-only Google Ads connector at `/api/mcp` that Lilikoi staff use from Claude after signing in with their dashboard Google account.

**Architecture:** Three read tools sit on a small Google Ads module that uses the app's stored manager credentials. A stateless MCP route exposes them. A minimal OAuth server in the same app issues its own short-lived tokens, using the existing NextAuth login to identify people.

**Tech Stack:** Next.js 14.2 App Router (JavaScript), `@modelcontextprotocol/sdk` 1.32.2, `jose` 6, `zod` 4, `google-ads-api` 26, MongoDB, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-google-ads-mcp-connector-design.md`

## Global Constraints

- No code path may call a Google Ads mutate method.
- Allowed emails: `allowedEmailDomain` from `src/lib/auth.js`.
- Base URL is `process.env.NEXTAUTH_URL` without a trailing slash. Resource URL is `${base}/api/mcp`.
- New env var `MCP_JWT_SECRET`, at least 32 characters. Fail with a clear error if missing; never fall back to another secret.
- Code 5 minutes, access token 1 hour, whole sign-in 30 days.
- Row limit: default 100, maximum 1,000.
- Never log or return credentials, tokens, codes or raw upstream auth errors.
- Work on `main`. Commit messages carry no AI attribution. Frank pushes.
- Run `npx next lint` before the final commit. Reuse the dev server on :3000, and do not run `next build` while it is running.

## Review Focus

1. Account ID typed as `123-456-7890`: works the same as `1234567890`. (Task 1)
2. More rows exist than the limit: the result says `truncated: true`. (Task 1)
3. A misspelled field: Claude receives Google's message and can correct itself, not a generic failure. (Task 1)
4. Someone signed out, or signed in with a non-Lilikoi account, opens the authorize link: they go to sign-in and return with every parameter intact. (Task 4)
5. A code or refresh token is used twice: the second use fails with `invalid_grant`. (Task 2)

## File Structure

| File | Responsibility |
|---|---|
| `src/lib/mcp/googleAdsRead.js` | Accounts, field lookup, query building, row formatting |
| `src/lib/mcp/oauth.js` | Config, redirect rules, JWTs, PKCE check |
| `src/lib/mcp/oauthStore.js` | One-time codes and refresh tokens in Mongo |
| `src/lib/mcp/server.js` | Tool definitions, instructions, call logging |
| `src/app/api/mcp/route.js` | Bearer check and MCP transport |
| `src/app/api/mcp-oauth/{register,token,approve}/route.js` | OAuth endpoints |
| `src/app/.well-known/oauth-protected-resource/api/mcp/route.js` | Resource discovery |
| `src/app/.well-known/oauth-authorization-server/route.js` | Sign-in discovery |
| `src/app/connect/authorize/page.js` | Consent page |

---

### Task 1: Google Ads read module

**Files:**
- Create: `src/lib/mcp/googleAdsRead.js`
- Test: `src/__tests__/lib/mcp/googleAdsRead.test.js`

**Interfaces:**
- Consumes: `getCredentials()` from `dbFunctions.js`; `getCached(key)` and `setCached(key, data, ttlMs)` from `serverCache.js`.
- Produces:
  - `class AdsReadError extends Error`: its message is safe to show to the AI client
  - `buildQuery({ resource, fields, conditions = [], orderings = [], limit = 100 }) -> string`
  - `formatRow(row, fields) -> object` keyed by full field name
  - `listAccounts() -> Promise<Array<{ id, name, currency, timeZone }>>`
  - `getResourceFields(resource) -> Promise<{ resource, selectable, filterable, sortable }>`
  - `searchAds({ customerId, ...buildQuery args }) -> Promise<{ rows, rowCount, truncated }>`

- [ ] **Step 1: Write the failing tests**

Mock `google-ads-api` with `vi.importActual` so the real `fields` and `enums` are kept and only `GoogleAdsApi` is replaced. Mock `dbFunctions` and `serverCache`. The account list mock returns one account with ID `1234567890`.

```js
it('builds GAQL and asks for one extra row', () => {
  expect(buildQuery({ resource: 'campaign', fields: ['campaign.name', 'metrics.clicks'],
    conditions: ['segments.date DURING LAST_30_DAYS', 'metrics.clicks > 0'],
    orderings: ['metrics.clicks DESC'], limit: 10 })).toBe(
    'SELECT campaign.name, metrics.clicks FROM campaign WHERE segments.date DURING LAST_30_DAYS AND metrics.clicks > 0 ORDER BY metrics.clicks DESC LIMIT 11 PARAMETERS omit_unselected_resource_names=true');
});
it.each(['lead_form_submission_data', 'local_services_lead', 'local_services_lead_conversation'])('blocks %s', (resource) => {
  expect(() => buildQuery({ resource, fields: [`${resource}.id`] })).toThrow(AdsReadError);
});
it.each([
  { resource: 'campaign; x', fields: ['campaign.id'] },
  { resource: 'campaign', fields: ['campaign.*'] },
  { resource: 'campaign', fields: [] },
  { resource: 'campaign', fields: ['campaign.id'], limit: 1001 },
])('rejects invalid input', (args) => expect(() => buildQuery(args)).toThrow(AdsReadError));
it('flattens rows and names enums', () => {
  expect(formatRow({ campaign: { status: 2 }, segments: { device: 4 }, metrics: { clicks: 0 } },
    ['campaign.status', 'segments.device', 'metrics.clicks', 'campaign.name']))
    .toEqual({ 'campaign.status': 'ENABLED', 'segments.device': 'DESKTOP', 'metrics.clicks': 0, 'campaign.name': null });
});
it('accepts a hyphenated ID', async () => {
  query.mockResolvedValueOnce([{ campaign: { id: 1 } }]);
  expect(await searchAds({ customerId: '123-456-7890', resource: 'campaign', fields: ['campaign.id'] }))
    .toEqual({ rows: [{ 'campaign.id': 1 }], rowCount: 1, truncated: false });
});
it('flags truncation', async () => {
  query.mockResolvedValueOnce([{ campaign: { id: 1 } }, { campaign: { id: 2 } }]);
  const r = await searchAds({ customerId: '1234567890', resource: 'campaign', fields: ['campaign.id'], limit: 1 });
  expect(r).toMatchObject({ rowCount: 1, truncated: true });
});
it('refuses accounts outside the manager account', async () => {
  await expect(searchAds({ customerId: '9999999999', resource: 'campaign', fields: ['campaign.id'] })).rejects.toThrow(/list_accounts/);
  expect(query).not.toHaveBeenCalled();
});
it('passes on Google query errors', async () => {
  query.mockRejectedValueOnce({ errors: [{ message: "Unrecognized field in the query: 'campaign.nope'." }] });
  await expect(searchAds({ customerId: '1234567890', resource: 'campaign', fields: ['campaign.nope'] })).rejects.toThrow(/campaign\.nope/);
});
it('hides errors without a Google errors list', async () => {
  query.mockRejectedValueOnce(new Error('invalid_grant secret-detail'));
  const err = await searchAds({ customerId: '1234567890', resource: 'campaign', fields: ['campaign.id'] }).catch((e) => e);
  expect(err).toBeInstanceOf(AdsReadError);
  expect(err.message).not.toContain('secret-detail');
});
```

Also test `getResourceFields` with a stubbed `fetch`: `campaign'x` is rejected without a fetch; results are sorted and split by flag; `nextPageToken` is followed; a cached value skips `fetch`.

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run src/__tests__/lib/mcp/googleAdsRead.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement the module**

- Resource pattern `/^[a-z][a-z0-9_]*$/`; field pattern `/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/`. The three blocked resources are also refused as a field prefix and in `getResourceFields`.
- `listAccounts`: query `customer_client` on the manager account where `status = 'ENABLED'` and `manager = FALSE`, at all levels. Cache as `mcp:accounts:v1` for 1 hour.
- `formatRow`: enum type name is `fields.enumFields[field]`, and its names are `enums[typeName][value]`. Map arrays item by item.
- `getResourceFields`: get an access token with `OAuth2Client`, then POST to `https://googleads.googleapis.com/v26/googleAdsFields:search` with the `developer-token` header. Run the two queries below and merge them. Cache as `mcp:fields:v26:<resource>` for 24 hours.

```sql
SELECT name, selectable, filterable, sortable WHERE name LIKE '<resource>.%' AND category = 'ATTRIBUTE'
SELECT name, selectable, filterable, sortable WHERE selectable_with CONTAINS ANY('<resource>')
```

- [ ] **Step 4: Run the tests again.** Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/mcp/googleAdsRead.js src/__tests__/lib/mcp/googleAdsRead.test.js
git commit -m "feat(mcp): read-only Google Ads query module"
```

### Task 2: OAuth rules and token storage

**Files:**
- Modify: `package.json`, `package-lock.json` via `npm install jose@^6 @modelcontextprotocol/sdk@1.32.2`
- Create: `src/lib/mcp/oauth.js`, `src/lib/mcp/oauthStore.js`
- Test: `src/__tests__/lib/mcp/oauth.test.js`, `src/__tests__/lib/mcp/oauthStore.test.js`

**Interfaces:**
- Produces from `oauth.js`:
  - `getOAuthConfig() -> { issuer, resource, secret }`
  - `isAllowedRedirectUri(uri) -> boolean`
  - `redirectUriMatches(registered: string[], requested) -> boolean`: exact, except that loopback ports are ignored
  - `createClientId(redirectUris) -> Promise<string>`, `readClientId(clientId) -> Promise<{ redirectUris } | null>`
  - `createTicket(payload) -> Promise<string>`, `readTicket(ticket) -> Promise<object | null>`: 10-minute consent ticket
  - `createAccessToken(email) -> Promise<string>`, `verifyAccessToken(token) -> Promise<{ email } | null>`
  - `verifyPkce(verifier, challenge) -> boolean`
- Produces from `oauthStore.js`:
  - `issueCode({ email, clientId, redirectUri, codeChallenge }) -> Promise<string>`
  - `consumeCode(code) -> Promise<{ email, clientId, redirectUri, codeChallenge } | null>`
  - `issueRefreshToken({ email, clientId, signInExpiresAt? }) -> Promise<string>`
  - `consumeRefreshToken(token, clientId) -> Promise<{ email, clientId, signInExpiresAt } | null>`

- [ ] **Step 1: Write the failing tests**

```js
it.each([
  ['https://claude.ai/api/mcp/auth_callback', true],
  ['http://localhost:3118/callback', true],
  ['http://127.0.0.1:5000/callback', true],
  ['https://claude.ai.evil.com/api/mcp/auth_callback', false],
  ['https://claude.ai/api/mcp/auth_callback?x=1', false],
  ['http://localhost:3118/other', false],
  ['http://user@localhost:3118/callback', false],
  ['javascript:alert(1)', false],
])('redirect %s -> %s', (uri, ok) => expect(isAllowedRedirectUri(uri)).toBe(ok));
it('ignores only the loopback port', () => {
  expect(redirectUriMatches(['http://localhost/callback'], 'http://localhost:4000/callback')).toBe(true);
  expect(redirectUriMatches(['http://localhost/callback'], 'https://claude.ai/api/mcp/auth_callback')).toBe(false);
});
it('checks the RFC 7636 example', () => {
  expect(verifyPkce('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk', 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(true);
  expect(verifyPkce('wrong', 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(false);
});
it('keeps token types separate', async () => {
  expect(await verifyAccessToken(await createAccessToken('a@lilikoiagency.com'))).toEqual({ email: 'a@lilikoiagency.com' });
  expect(await verifyAccessToken(await createTicket({ email: 'a@lilikoiagency.com' }))).toBeNull();
  expect(await verifyAccessToken(await createAccessToken('x@gmail.com'))).toBeNull();
});
it('uses a code once', async () => {
  const code = await issueCode(grant);
  expect(await consumeCode(code)).toEqual(grant);
  expect(await consumeCode(code)).toBeNull();
});
```

Also test:
- an access token is rejected after 1 hour, or with another audience (fake timers; re-sign with another `aud`)
- `getOAuthConfig` throws when the secret is missing or under 32 characters
- an expired code returns null
- a refresh token works once, is not consumed by the wrong `clientId`, and keeps its original `signInExpiresAt`
- stored records contain no raw code or token

Use a small in-memory fake collection with `insertOne`, `findOneAndDelete` and `createIndex`.

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run src/__tests__/lib/mcp`
Expected: the new files FAIL, module not found.

- [ ] **Step 3: Implement `oauth.js`**

HS256 JWTs via `jose`, with the issuer set to `issuer` and a distinct `typ` header for each kind (`mcp-client`, `mcp-ticket`, `at+jwt`), checked on read. Access tokens have `aud = resource` and `sub = email`. Client IDs are signed JWTs that hold the redirect addresses and a random `jti`, so registration needs no database writes and does not expire. Compare PKCE values with `timingSafeEqual` after a length check.

- [ ] **Step 4: Implement `oauthStore.js`**

Collection `tokensApi.McpGrants`, records `{ _id: sha256(token), kind, ..., expiresAt }`, with a TTL index on `expiresAt`. Tokens are 32 random bytes, base64url. Consume with one atomic `findOneAndDelete` that filters on hash, kind, `expiresAt > now` and, for refresh tokens, `clientId`. `signInExpiresAt` defaults to 30 days from now and is also the record's `expiresAt`.

- [ ] **Step 5: Run the tests again.** Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json src/lib/mcp src/__tests__/lib/mcp
git commit -m "feat(mcp): connector sign-in tokens and storage"
```

### Task 3: Discovery, registration and token endpoints

**Files:**
- Create: both `.well-known` routes, `src/app/api/mcp-oauth/register/route.js`, `src/app/api/mcp-oauth/token/route.js`
- Test: `src/__tests__/api/mcp-oauth.test.js`

**Interfaces:**
- Consumes: everything produced by Task 2.
- Produces: the public endpoints below.

- [ ] **Step 1: Write the failing tests** (real `oauth.js`, mocked `oauthStore.js`, `NEXTAUTH_URL=https://app.test`)

```js
expect(resourceMetadata).toEqual({ resource: 'https://app.test/api/mcp', authorization_servers: ['https://app.test'],
  bearer_methods_supported: ['header'], scopes_supported: ['google_ads.read'] });
expect(serverMetadata).toEqual({ issuer: 'https://app.test',
  authorization_endpoint: 'https://app.test/connect/authorize',
  token_endpoint: 'https://app.test/api/mcp-oauth/token',
  registration_endpoint: 'https://app.test/api/mcp-oauth/register',
  response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
  scopes_supported: ['google_ads.read'], authorization_response_iss_parameter_supported: true });
```

| Test | Expected |
|---|---|
| Register with the claude.ai callback | 201 with `client_id`, the same `redirect_uris`, `token_endpoint_auth_method: 'none'` |
| Register with any address not allowed, or none | 400 `invalid_redirect_uri` |
| Exchange a valid code (form-encoded) | 200 with `access_token`, `refresh_token`, `token_type: 'Bearer'`, `expires_in: 3600`; header `Cache-Control: no-store` |
| Used code, wrong verifier, wrong client or wrong redirect | 400 `invalid_grant` |
| `resource` sent and not ours | 400 `invalid_target` |
| Valid refresh token | 200 with a new refresh token carrying the same `signInExpiresAt` |
| Used refresh token | 400 `invalid_grant` |
| Other grant type | 400 `unsupported_grant_type` |

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run src/__tests__/api/mcp-oauth.test.js`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement the four routes.** Export `dynamic = 'force-dynamic'` from each so the URLs are read at runtime.

- [ ] **Step 4: Run the tests again.** Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/.well-known src/app/api/mcp-oauth src/__tests__/api/mcp-oauth.test.js
git commit -m "feat(mcp): connector discovery and token endpoints"
```

### Task 4: Consent page

**Files:**
- Create: `src/app/connect/authorize/page.js`, `src/app/api/mcp-oauth/approve/route.js`
- Modify: `src/app/page.js:17-19`
- Test: `src/__tests__/api/mcp-approve.test.js`, `src/__tests__/lib/mcp/authorizeRequest.test.js`

**Interfaces:**
- Consumes: Task 2 functions; `getAllowedSession()` from `routeAuth.js`.
- Produces: `parseAuthorizeRequest(searchParams) -> Promise<{ ok: true, request: { clientId, redirectUri, codeChallenge, state } } | { ok: false, message }>`, added to `oauth.js`.

- [ ] **Step 1: Write the failing tests**

- `parseAuthorizeRequest` returns `ok: false` for each of: unreadable `client_id`; `redirect_uri` not registered to that client; `response_type` other than `code`; missing challenge; `code_challenge_method` other than `S256`; a `resource` that is not ours. A valid request returns the four values unchanged.
- Approve with a valid ticket and matching session: 303 to `redirectUri` with `code`, the original `state` and `iss`.
- Approve with a ticket made for another email: 403 and no code issued.
- Approve with no session: 401. With an invalid ticket: 400.

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run src/__tests__/api/mcp-approve.test.js src/__tests__/lib/mcp/authorizeRequest.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement the page and approve route**

- Invalid request: show the message on the page. Never redirect to an unchecked address.
- No allowed session: redirect to `/?callbackUrl=` plus the encoded full `/connect/authorize?...` path.
- Otherwise: a ticket holding the request and email, inside a form that POSTs to `/api/mcp-oauth/approve`. Send `X-Frame-Options: DENY` for `/connect/:path*` through `headers()` in `next.config.mjs`.
- Copy: heading "Connect Google Ads"; body "Signed in as {email}. This lets the app at {redirect host} read Google Ads data for all Lilikoi client accounts. It can't make changes."; button "Allow"; link "Cancel" to `/dashboard`.
- Style: white, Geist, grey lines, purple button, matching the dashboard.

- [ ] **Step 4: Send signed-in visitors on to `callbackUrl`**

In `src/app/page.js`, change `redirect("/dashboard")` to `redirect(callbackUrl)`. Also make `callbackUrl` fall back to `/dashboard` when it starts with `//` or `/\`.

- [ ] **Step 5: Run the tests, then check in the browser**

Expected: PASS. On :3000, open a valid authorize link while signed out. After Google sign-in, the consent page appears with the right email.

- [ ] **Step 6: Commit**

```bash
git add src/app/connect src/app/page.js src/app/api/mcp-oauth/approve src/lib/mcp/oauth.js next.config.mjs src/__tests__
git commit -m "feat(mcp): connector consent page"
```

### Task 5: MCP endpoint and tools

**Files:**
- Create: `src/lib/mcp/server.js`, `src/app/api/mcp/route.js`
- Test: `src/__tests__/api/mcp.test.js`

**Interfaces:**
- Consumes: Task 1 functions, `verifyAccessToken`, `getOAuthConfig`.
- Produces: `createMcpServer({ email }) -> McpServer`.

- [ ] **Step 1: Write the failing tests** (mock `googleAdsRead.js` functions but keep the real `AdsReadError`; mock `mongoose.js`)

```js
it('asks for sign-in', async () => {
  const res = await POST(rpc('tools/list', {}, { token: null }));
  expect(res.status).toBe(401);
  expect(res.headers.get('www-authenticate')).toBe(
    'Bearer resource_metadata="https://app.test/.well-known/oauth-protected-resource/api/mcp", scope="google_ads.read"');
});
it('offers exactly three read-only tools', async () => {
  const { result } = await (await POST(rpc('tools/list'))).json();
  expect(result.tools.map((t) => t.name).sort()).toEqual(['get_resource_fields', 'list_accounts', 'search']);
  expect(result.tools.every((t) => t.annotations.readOnlyHint === true)).toBe(true);
});
```

Also test:
- an invalid token gets the same 401
- `search` passes its arguments through and returns the JSON as text
- an `AdsReadError` becomes `isError: true` with its message; any other error becomes "Something went wrong reading Google Ads."
- the log record has exactly `email, tool, customerId, resource, ok, durationMs, timestamp`
- a failed log write does not fail the call
- `GET` and `DELETE` return 405

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run src/__tests__/api/mcp.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement `server.js`**

Use `McpServer.registerTool` with zod inputs and `annotations: { readOnlyHint: true }`. Put every line of the spec's "Tool instructions tell Claude" list in the server `instructions` and repeat it in the `search` description, along with: call `list_accounts` first when the ID is unknown; call `get_resource_fields` instead of guessing fields; dates are `YYYY-MM-DD` with a start and end, or a range such as `DURING LAST_30_DAYS`; mention it when a result is truncated. Log to `tokensApi.McpCallLog` with a 90-day TTL index on `timestamp`.

- [ ] **Step 4: Implement the route**

Create a new server and `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })` for each request. Export `runtime = 'nodejs'`, `dynamic = 'force-dynamic'` and `maxDuration = 60`.

- [ ] **Step 5: Run all tests.** Run: `npm test`. Expected: PASS, including existing tests.

- [ ] **Step 6: Commit**

```bash
git add src/lib/mcp/server.js src/app/api/mcp src/__tests__/api/mcp.test.js
git commit -m "feat(mcp): read-only Google Ads connector endpoint"
```

### Task 6: Check with real clients and document

**Files:**
- Modify: `README.md`, with a "Google Ads connector" section: what it does, the URL, how to add it, `MCP_JWT_SECRET`, how to revoke someone

- [ ] **Step 1: Local check with Claude Code.** Add a generated `MCP_JWT_SECRET` to `.env`, confirm `NEXTAUTH_URL` is `http://localhost:3000`, and restart the one dev server. Run `claude mcp add --transport http lilikoi-google-ads http://localhost:3000/api/mcp`, then sign in through `/mcp`.
Expected: three tools are listed.

- [ ] **Step 2: Check the numbers.** For two accounts, one directly under the manager account and one under the sub-manager, ask for last month's cost, clicks and conversions by campaign.
Expected: totals match the Google Ads UI for the same dates. Frank confirms.

- [ ] **Step 3: Check the limits.** Ask it to pause a campaign, and ask for lead form submissions.
Expected: it has no tool for the first, and the second is refused.

- [ ] **Step 4: Write the README section.** To revoke someone: delete their `McpGrants` records; access ends within 1 hour.

- [ ] **Step 5: Lint, build and commit.** Stop the dev server, then run `npx next lint` and `npx next build`.
Expected: no errors.

```bash
git add README.md
git commit -m "docs(mcp): connector setup"
```

- [ ] **Step 6: Go live (Frank).** Add a different `MCP_JWT_SECRET` in Vercel, confirm production `NEXTAUTH_URL` is the exact public address, and push `main`. Add `https://<app address>/api/mcp` as a custom connector in Claude. On Team or Enterprise, an Owner does this.
Expected: sign-in works on claude.ai and repeating Step 2 gives the same numbers.
