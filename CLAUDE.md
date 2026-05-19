Here is the `CLAUDE.md` for the new AI chat, based on our entire conversation and the transfer documentation we just created. It contains every critical detail needed to continue.

```markdown
# GTAO Weekly Bot — Project Instructions

## Overview
GitHub Actions cron job that scrapes three sources every Thursday and posts a GTA Online weekly update to Discord via Components V2 (webhook). Serverless, runs once per week.

**Repo:** `github.com/TylerBits/GTAO-Newswire`  
**Language:** TypeScript (Node 20 + ts-node)  
**Schedule:** `cron: '10 9 * * 4'` (Thursday 09:10 UTC)

## Pipeline (src/index.ts)
1. `buildVehicleLinkCache()` — builds `data/vehicle-links.json` from gta.wiki
2. `fetchRockstarListing()` — Playwright scrapes newswire
3. `filterRecent()` — 7‑day cutoff
4. `enrichArticles()` — Playwright fetches full article body + sections with images
5. `fetchIGTAData(publishedAt)` — axios+cheerio from igrandtheftauto.com
6. `formatArticleMessages(article, igtaData)` — merges Rockstar images + iGTA data + wiki prices into Components V2
7. `postAllArticles()` — POSTs `{ flags: 32768, components }` to webhook (with `?wait=true&with_components=true`)
8. `markPosted()` — updates `data/posted-articles.json`

## File Map
```
src/
├── index.ts         — orchestrator
├── fetcher.ts       — Playwright scraper (Rockstar Newswire)
├── igta.ts          — iGrandTheftAuto.com scraper (axios+cheerio)
├── prices.ts        — gta.wiki API: link cache, infobox prices
├── filter.ts        — GTA Online tag + 7‑day filter
├── tracker.ts       — deduplication
├── formatter.ts     — Components V2 builder + image matching
└── poster.ts        — webhook POST
data/
├── posted-articles.json   — posted URLs (CI commits)
├── vehicle-links.json     — vehicle name → wiki URL cache (90‑day TTL)
└── vehicle-prices.json    — deprecated (prices fetched live)
.github/workflows/
└── weekly-news.yml
```

## Key Data Sources

### Rockstar Newswire (fetcher.ts)
- **URL:** `https://www.rockstargames.com/newswire`
- **Method:** Playwright headless Chromium (React SPA — never use Cheerio/fetch)
- **Output:** `Article { title, url, imageUrl, publishedAt, tags, sections[] }`
- **Sections:** each has `{ image, heading, headingLevel, text }`
- Body element selector order: `article` → `[class*="article"]` → `[class*="content"]` → `[class*="newswire"]` → `main`
- Lazy images: check `data-src` → `data-lazy-src` → `srcset` → `src`
- ESRB text filtered; "Related Story" cutoff via heading check

### iGrandTheftAuto.com (igta.ts)
- **URL pattern:** `https://www.igrandtheftauto.com/gtaonline/news/this-week-in-gta-online-{month}-{day}-{year}`
- **Method:** axios GET (server‑rendered HTML) + cheerio
- **Date:** use UTC methods (`getUTCMonth()`, `getUTCDate()`, `getUTCFullYear()`)
- Tries `publishedAt` date first, then one day before (HEAD check)
- **Output:** `IGTAData { bonuses, discounts, challenge, salvage, gunvan, freeVehicles, races, gtaPlus, extras[] }`
- **Parser:** state machine with `detectSection()` mapping `##` headers to `SectionKey`
- Bonus regex: `/[xX×]/` to handle `2× GTA$ and RP`
- Footer lines (comments/cookies/reCAPTCHA) filtered via `FOOTER_STOP_RE`
- `###` subheaders rendered as bold, not broken markdown

### gta.wiki Vehicle Prices (prices.ts)
- **Domain:** `https://gta.wiki` (moved from Fandom March 2026) — **never** use `gta.fandom.com`
- **API:** `https://gta.wiki/api.php?action=parse&page=SLUG&prop=text&format=json`
- **Link cache:** built from `Vehicles_in_GTA_Online` page, section `id="Vehicles_by_class"` (NOT the TOC)
- **Cache keys:** lowercase with spaces (e.g., `"jb 700"`, `"pipistrello"`)
- **href prefix:** gta.wiki uses `/w/` (parser accepts both `/w/` and `/wiki/`)
- **Price extraction (infobox regex):**
  ```
  /<div class="infobox-row-label">Price<\/div>\s*<div class="infobox-row-value">.*?([0-9,]+)/s
  ```
  (Verified with live API: `<div class="infobox-row-label">Price</div><div class="infobox-row-value"><a href="/w/Money">$</a>608,000...`)
- `extractModelName()` strips manufacturer prefix + class parentheses
- `lookupVehicleLink()` tries 5 strategies (full, deaccented, model-only, model‑only deaccented, word-by-word strip)
- Prices fetched fresh every run (no caching)

## Discord Formatting (formatter.ts)

### Components V2 Structure
Each section is a Container (type 17, accent: `0xF39200`):
- **Intro:** breadcrumb, title, subtitle, date, hero image (MediaGallery type 12)
- **Bonuses/Challenges/Discounts:** `##` header + bullets with emoji
- **Discounts:** grouped under `## **40% off**`, `## **30% off**`, `## FREE`; vehicle lines have wiki links + strikethrough prices
- **Other:** Salvage Yard, Gun Van, Free Vehicles (bold subgroup labels), Races, GTA+, extras

### Text Processing
Pipeline: `applyBold() → addEmoji() → stripFiller() → promoteWeeklyChallenge() → bulletize()`
- Bold: `**4X**`, `**50% off**`, `**FREE**`
- Emoji: `GTA$` → `💵`, `RP` → `🌐`
- Filler: sentences <50 chars with no game terms removed
- Weekly Challenge promoted to `###` header

### Image Matching
Keyword map (Rockstar heading → iGTA key):
- `rewards/helmet/suit/jacket/tee/clothing` → `rewards`
- `challenge/weekly` → `challenge`
- `discount/% off/on sale/free` → `discounts`
- `salvage/robbery/scrap/tow` → `salvage`
- `gun van/armory` → `gunvan`
- `race/time trial/premium race` → `races`
- Fallback: positional (index N → index N)

### Message Splitting
- Max 40 components per message
- Max 4000 text characters per message
- `countComponents()` and `countTextChars()` enforce limits

## Known Bugs (Priority Order)

1. **Four vehicles missing links/prices:** Överflöd Pipistrello, Dewbauchee JB 700, Karin 190z, Übermacht Rhinehart. All exist in `vehicle-links.json` but `lookupVehicleLink` fails due to key mismatch (cache uses spaces, lookup uses underscores). API slugs verified working. Fix: normalize both sides to spaces; ensure MANUFACTURERS deaccenting matches.

2. **Dewbauchee Rapid GT Cabrio empty API:** `parse["Rapid_GT_Cabrio"] html EMPTY`. Likely fallback to slug misses the correct page. Should be resolved by fixing Bug 1.

3. **GTA+ section not rendered:** `gtaPlus:false` in parser output. Section not detected by `detectSection()`.

4. **Image matching overlaps:** GTA+ text matching `discounts` via keyword "free". Tighten discount keyword matching.

## Critical Rules

1. **Never** replace Playwright with Cheerio/fetch for Rockstar.
2. **Never** use `__NEXT_DATA__`.
3. **Never** remove 7‑day filter.
4. Webhooks require `?wait=true&with_components=true` and `{ flags: 32768, components: [...] }`.
5. Image URLs: `encodeURI(decodeURI(url))`.
6. Wiki domain: **`gta.wiki`**, not `gta.fandom.com`.
7. gta.wiki hrefs use **`/w/`**, not `/wiki/`.
8. Infobox price regex targets `<div class="infobox-row-label">Price</div>`, not `<th>Price</th>`.
9. Link cache keys are **lowercase with spaces**.
10. All changes must pass `npm run build`.

## Environment
- `DISCORD_WEBHOOK_URL` (in `.env` and GitHub Secrets)
- `DISCORD_BOT_TOKEN` / `DISCORD_GTASERIES_CHANNEL_ID` (deprecated)

## Common Commands
```bash
npm run build
npm run start
npm run start -- --rebuild-links   # force rebuild vehicle link cache
echo [] > data\posted-articles.json
del data\vehicle-links.json
npm run start > logs.txt 2>&1      # save full logs
```

## Validation (PowerShell)
Check a wiki price:
```powershell
powershell -Command "$html = (Invoke-RestMethod -Uri 'https://gta.wiki/api.php?action=parse&page=Novak&prop=text&format=json').parse.text.'*'; $html -match 'Price'; $html.Substring($html.IndexOf('Price'), 200)"
```

Test missing slugs:
```powershell
powershell -Command "$slugs = @('Pipistrello', 'JB_700', '190z', 'Rhinehart'); foreach ($s in $slugs) { $url = 'https://gta.wiki/api.php?action=parse&page=' + $s + '&prop=text&format=json'; try { $r = Invoke-RestMethod -Uri $url; $len = $r.parse.text.'*'.Length; Write-Host \"$s : $len chars\" } catch { Write-Host \"$s : FAILED\" } }"
```

## Current State Summary
- All vehicle prices are now correct (infobox regex working).
- Link cache populated with hundreds of vehicles.
- Four vehicles still missing links due to key mismatch (Bug 1).
- GTA+ section not appearing (Bug 3).
- Image matching has minor overlap (Bug 4).
```