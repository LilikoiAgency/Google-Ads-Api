# Google Ads Api
 Connecting to google ads api

## Google Ads connector (MCP)

Lets the team ask Claude about client Google Ads accounts. It is read-only: there are no tools that change an account.

**Address:** `https://<app address>/api/mcp`

**Add it**
- Claude on a Team or Enterprise plan: an Owner adds the address as a custom connector, then each person connects and signs in.
- Claude on an individual plan: add the address as a custom connector in your own settings.
- Claude Code: `claude mcp add --transport http lilikoi-google-ads https://<app address>/api/mcp`, then sign in through `/mcp`.

Each person signs in with their own `@lilikoiagency.com` Google account, and again every 30 days. Everyone who signs in can read every active client account.

**Tools:** `list_accounts`, `get_resource_fields`, `search`

**Environment variables**
- `MCP_JWT_SECRET`: a random value of at least 32 characters. Use a different one for local and production. Changing it disconnects everyone, and they must add the connector again.
- `NEXTAUTH_URL`: must be the exact public address of the app.

**Remove someone's access:** delete their records (by `email`) from `tokensApi.McpGrants`, and disable their Google account so they can't sign in again. Access ends within an hour.

**Usage log:** `tokensApi.McpCallLog` keeps who called which tool on which account for 90 days. It does not keep results.

Design: `docs/superpowers/specs/2026-12-16-google-ads-mcp-connector-design.md`
