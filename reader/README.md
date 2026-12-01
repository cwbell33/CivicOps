# CivicOps reader

Reads public civic calendars live, so the Civic Post Desk artifact's Refresh button works from a phone. It is separate from the website: its own Vercel project, no Next.js, no storage and no keys. The website can change or go away without affecting it.

- `api/mcp.js`: a read-only MCP server, added to Claude as a custom connector named `CivicOps`. It is public, but can only fetch the addresses in `lib/sources.js`.
- `lib/sources.js`: the calendars. The website's Quick links and the refresh scripts use this list too.
- `lib/read-sources.js`: reads each calendar for the next 6 weeks.
- `lib/ics.js`: works out repeating and rescheduled events from `.ics` feeds.

## Deploy

1. In Vercel, add a new project from this repo and set **Root Directory** to `reader`.
2. In Claude, add a custom connector named exactly `CivicOps` with the address `https://<the project's domain>/api/mcp`.
