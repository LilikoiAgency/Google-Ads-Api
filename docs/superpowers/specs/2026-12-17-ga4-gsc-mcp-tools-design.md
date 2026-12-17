# GA4 and Search Console tools for the MCP connector: Design

**Date:** 2026-12-17
**Status:** Tool list approved by Frank. Read-only.
**Builds on:** `2026-12-16-google-ads-mcp-connector-design.md` (sign-in, hosting and logging are unchanged)

## Intent

Let the team ask about paid, organic and website data in one conversation, through the connector they already have.

**Non-goals:** any edits; a ready-made paid vs. organic tool (wait until people ask for it); GA4 realtime and funnels.

## Approaches

| Approach | Trade-off |
|---|---|
| **Add to the existing connector (picked)** | One address and sign-in, and questions can span all three. The AI sees ten tools, so new names carry a `ga4_` or `gsc_` prefix. |
| Separate connectors | Shorter tool lists, but three things to add and sign in to. |

## Tools

| Tool | Reads |
|---|---|
| `ga4_list_properties` | Properties the service account can see |
| `ga4_get_fields` | One property's dimensions and metrics, including custom ones |
| `ga4_run_report` | Any metrics by any dimensions for one date range |
| `gsc_list_sites` | Sites the agency login can see |
| `gsc_query` | Clicks, impressions, CTR and position |
| `gsc_inspect_url` | Index status for 1 to 10 URLs (24-hour cache shared with the dashboard) |
| `gsc_list_sitemaps` | Sitemap status, errors and warnings |

The Google Ads tools keep their names, so existing connections keep working.

## Rules for correct answers

- Default 100 rows, maximum 1,000, with `truncated: true` when more exist.
- Both query tools return Google's own `totals`. Adding up rows is wrong: Search Console hides rare queries, and GA4 users can appear in several rows.
- Search Console can't sort or filter by metric. `gsc_query` reads up to 25,000 rows, then sorts and filters here. `sourceCapped: true` means Google may have more rows than that.
- GA4 results pass on thresholding, sampling and "(other)" row warnings.
- Properties and sites must be in the matching list.
- Detailed rules live in each tool's description. Some clients cut descriptions and instructions at 2 KB, so each stays under that.

## Known limits

- Analytics covers only clients who granted the service account Viewer access.
- People who connected before this change get the new tools without approving again. They can already see the same data in the dashboard.
- The OAuth scope is still called `google_ads.read`. Renaming it could break existing connections.
