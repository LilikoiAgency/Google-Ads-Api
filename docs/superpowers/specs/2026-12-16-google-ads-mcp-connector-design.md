# Google Ads MCP Connector: Design

**Date:** 2026-12-16
**Status:** Approach agreed (built into this app, read-only). This document and its plan await Frank's review.

## Intent

Let the Lilikoi team ask Claude, ChatGPT or Grok questions about client Google Ads accounts and get live metrics. People add one connector URL, sign in with the same Google account they use for the dashboard, and ask.

**Goals**
- Sign-in is limited to `@lilikoiagency.com`, the same rule as the dashboard.
- Data comes through the app's stored manager-account connection. Nobody needs their own Google Ads access.
- Same read abilities as Google's `google-ads-mcp`: find accounts, look up fields, query anything.

**Non-goals (for now):** any edits; Meta, Bing, GA4 or pacing data; per-person account limits; dashboard UI.

**Anti-goals:** a path that can change an account; Google or database credentials reaching the AI client; confident but wrong numbers.

## Approaches

| Approach | Trade-off |
|---|---|
| **Build into this app (picked)** | Reuses login, credentials and hosting. We must write the connector sign-in. |
| Host Google's Python server | Little code, but a second service to run, and each person needs their own Google Ads access. |
| Local install per person | Nothing to host, but setup on every machine. |

## Tools

Google's server has three read tools and six editing tools. We port the three read tools. The editing tools (assets, video upload, labels, label associations, negative keywords, shared negative sets) are not built, so there is nothing to switch on by accident.

| Our tool | Google's equivalent | Difference |
|---|---|---|
| `list_accounts` | `list_accessible_customers` | Google returns bare IDs. Ours returns name, ID, currency and time zone for every active client account, including those under sub-managers. |
| `get_resource_fields` | `get_resource_metadata` | Same: selectable, filterable and sortable fields for a resource. Cached for 24 hours. |
| `search` | `search` | Same structured inputs (`customer_id`, `resource`, `fields`, `conditions`, `orderings`, `limit`). No `login_customer_id`. Row cap, and statuses returned as names. |

Google's four documentation resources are skipped: they are large web pages, and `get_resource_fields` answers the same need.

### Rules for correct answers
- Default 100 rows, maximum 1,000. When more exist, the result says `truncated: true`.
- Only active accounts under our manager account can be queried.
- Tool instructions tell Claude:
  - Fields ending in `_micros`, and all average-cost and cost-per metrics, are in millionths of the account currency. Checked against live data on 2026-12-16.
  - Use `metrics.conversions` by default, which matches the Google Ads "Conversions" column. The dashboard uses `metrics.all_conversions`, so say which one was used.
  - Do not filter on status when reporting a past date range, or paused campaigns' spend disappears.
  - Never add up different currencies.
- `lead_form_submission_data`, `local_services_lead`, `local_services_lead_conversation` and `local_services_employee` are blocked because they can hold people's names or contact details.

## Sign-in

1. The AI client calls `/api/mcp`, gets a 401, and discovers our sign-in endpoints.
2. It registers itself and opens `/connect/authorize` in the browser.
3. The person signs in with Google through the existing login, then sees their email, where access is going, and an **Allow** button.
4. The client exchanges a one-time code for tokens.

**Rules**
- Connecting needs a Google sign-in from the last 10 minutes, because dashboard sessions renew without checking with Google.
- Changing `MCP_JWT_SECRET` ends every connection.
- OAuth authorization code flow with PKCE (S256 only).
- Codes can only go to the exact Claude, ChatGPT and Grok addresses listed in `src/lib/mcp/oauth.js`, or `/callback` on `localhost` / `127.0.0.1` at any port (Claude Code).
- Codes last 5 minutes and work once. Access tokens last 1 hour.
- Refresh tokens rotate on every use. The whole sign-in ends 30 days after it began, so people sign in again monthly and a departed employee cannot keep access indefinitely.
- Only hashes of codes and refresh tokens are stored.
- Tokens are valid only for this connector. They are never Google tokens.

## Logging

Each tool call records email, tool, account ID, resource, success and duration for 90 days. Results and filter values are not stored.

## Checked on 2026-12-16

Read-only test with the app's stored connection:
- 28 active client accounts: 12 directly under our manager account and 16 under a sub-manager.
- Queries work. The library's parser turns statuses and devices into numbers, so we read raw rows (`disable_parsing`), which keep the names.
- The library has no field lookup. `POST https://googleads.googleapis.com/v26/googleAdsFields:search` works with the stored credentials.

## Known limits

- Anyone with a Lilikoi email can ask about every client. The dashboard has no per-person limits either.
- What Claude queries is shared with the AI service they use (Anthropic, OpenAI or xAI), under that account's data settings.
- On Claude Team or Enterprise, an Owner adds the connector once for the organization.
- Other AI clients need their callback address added to the allowed list. Grok's is not documented by xAI and needs a live test.
