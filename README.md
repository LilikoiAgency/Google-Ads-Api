# Google Ads Api
 Connecting to google ads api

## Marketing data connector (MCP)

Lets the team ask Claude, ChatGPT or Grok about client Google Ads, Google Analytics and Search Console data. It is read-only: there are no tools that change anything.

**Address:** `https://dashboard.lilikoiagency.com/api/mcp`

**Add it**
- Claude on a Team or Enterprise plan: an Owner adds the address as a custom connector, then each person connects and signs in.
- Claude on an individual plan: add the address as a custom connector in your own settings.
- Claude Code: `claude mcp add --transport http lilikoi-google-ads https://dashboard.lilikoiagency.com/api/mcp`, then sign in through `/mcp`.
- ChatGPT: add the address as a custom MCP server under Plugins. Your workspace's settings may limit who can.
- Grok: grok.com/connectors, New Connector, Custom. On a Business or Enterprise plan, a team admin adds it first.

If an AI app can't connect, look in the app's logs for `refused redirect address`. Approved addresses are listed in `src/lib/mcp/oauth.js`.

Each person signs in with their own `@lilikoiagency.com` Google account, and again every 30 days. Everyone who signs in can read every client we have access to.

**Tools**
- Google Ads: `list_accounts`, `get_resource_fields`, `search`
- Google Analytics: `ga4_list_properties`, `ga4_get_fields`, `ga4_run_report`
- Search Console: `gsc_list_sites`, `gsc_query`, `gsc_inspect_url`, `gsc_list_sitemaps`

A client missing from Google Analytics still needs to grant access: see `docs/ga4-web-traffic-setup.md`. If Search Console stops working, reconnect it at `/api/gsc-auth`.

**Environment variables**
- `GA4_SA_KEY`: the Google Analytics service account key, shared with the dashboard.
- `MCP_JWT_SECRET`: a random value of at least 32 characters. Use a different one for local and production. Changing it disconnects everyone immediately, and they must connect again.
- Address: production always uses `https://dashboard.lilikoiagency.com` (set in `src/lib/mcp/oauth.js`). Elsewhere it uses `NEXTAUTH_URL`.

**Remove someone's access,** in this order:
1. Disable their Google account.
2. Wait 15 minutes, so a sign-in already under way can't be used.
3. Delete their records (by `email`) from `tokensApi.McpGrants`.

Access ends within an hour of step 3. This covers the connector only; the dashboard has its own session.

**Cut everyone off at once:** change `MCP_JWT_SECRET` and redeploy. This stops all access immediately.

**Usage log:** `tokensApi.McpCallLog` keeps who called which tool on which account, property or site for 90 days. It does not keep results.

Designs: `docs/superpowers/specs/2026-12-16-google-ads-mcp-connector-design.md`, `docs/superpowers/specs/2026-12-17-ga4-gsc-mcp-tools-design.md`
