# GTAO Weekly Bot — Project Instructions

GitHub Actions job that posts the GTA Online weekly update to Discord (Components V2 webhook).
**Repo:** `github.com/TylerBits/GTAO-Newswire` · TypeScript, Node 20

## Flow (`src/index.ts`)
1. Week = latest Thursday 10:00 UTC. Exit if `data/posted-weeks.json` says it is complete.
2. `fetcher.ts`: Playwright finds this week's Rockstar article (trigger + banner).
3. `sources.ts`: weekly data from GTA Boss, then Power Up Gaming (which sometimes serves GitHub an
   error page, and has no claimable or removed flags).
   Salvage sell/salvage values and claimable (`*`) come from gta.wiki `Salvage_Yard_Robberies`;
   a weekly salvage multiplier in the bonuses is applied to them.
   Car shop cards: price and removed flag from the sources (GTA Boss marks removed cars).
4. `prices.ts`: gta.wiki links, car pictures, class, missing prices.
5. `adapter.ts` maps the weekly data for `formatter.ts` + `renderer.ts`: one rendered image card per
   section (assets in `assets/`). `poster.ts`: POST, or PATCH earlier messages (leftovers deleted).
   The sources have no time trials or Kortz targets, so those cards stay hidden until one does.
   `DRY_RUN=true` writes the images to `dry-run/`.

Runs hourly until Friday 12:00 UTC. Before that it waits for both article and data; after, it posts
what it has (no banner, or banner + "list not available") and alerts.

Backup scheduler and slash commands: `worker/` (Cloudflare).

## Rules
- Never replace Playwright with Cheerio/fetch for Rockstar. Never use `__NEXT_DATA__`.
- Never remove the 7-day filter.
- Webhooks need `?wait=true&with_components=true` and `{ flags: 32768, components }`.
- Wiki is `gta.wiki` with `/w/` URLs, not Fandom or `/wiki/`.
- One request per data source per run; keep the source credit in the post.
- Do not work around a site that blocks the bot (iGrandTheftAuto blocks GitHub, so it was removed).
- All changes must pass `npm run build` and `npm test`.

## Secrets
`DISCORD_WEBHOOK_URL`, `ALERT_WEBHOOK_URL` (private channel).

## Check without posting
`gh workflow run weekly-news.yml -f dry_run=true`, or locally with `DRY_RUN=true npm start`.
