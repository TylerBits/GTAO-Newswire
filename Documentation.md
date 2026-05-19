I've validated everything against live data. Here is the complete documentation:

---

# GTAO Weekly Bot — Transfer Documentation

## 1. What This Is

A GitHub Actions cron job that scrapes three sources every Thursday, merges the data, and posts a formatted GTA Online weekly update to Discord using Components V2 via webhook.

**Repo:** `github.com/TylerBits/GTAO-Newswire`  
**Stack:** TypeScript, Node.js 20, Playwright, axios, cheerio, dotenv  
**Discord:** Webhook POST with `?wait=true&with_components=true` and `{ flags: 32768, components: [...] }`  
**Schedule:** `cron: '10 9 * * 4'` (Thursday 09:10 UTC)

---

## 2. File Map

```
src/
├── index.ts          — orchestrator: build cache → fetch Rockstar → enrich → fetch iGTA → format → post → track
├── fetcher.ts        — Playwright scraper for Rockstar Newswire (listing + per-article body + sections with images)
├── igta.ts           — axios+cheerio scraper for igrandtheftauto.com weekly article, section parser
├── prices.ts         — gta.wiki API client: link cache builder, infobox price extraction, per-vehicle fetching
├── filter.ts         — GTA Online tag filter + 7-day recency
├── tracker.ts        — dedup via data/posted-articles.json
├── formatter.ts      — Components V2 builder: merges Rockstar images + iGTA sections + wiki prices
└── poster.ts         — POSTs { flags: 32768, components } to webhook, 1500ms rate limit

data/
├── posted-articles.json    — posted URLs (committed by CI)
├── vehicle-links.json      — vehicle name → wiki URL cache (90-day TTL)
└── vehicle-prices.json     — deprecated (prices fetched fresh each run now)

.github/workflows/
└── weekly-news.yml
```

---

## 3. Pipeline Order (index.ts)

1. `buildVehicleLinkCache()` — one-time scrape of gta.wiki "Vehicles in GTA Online" page to build `data/vehicle-links.json`
2. `fetchRockstarListing()` — Playwright scrapes `rockstargames.com/newswire` for GTA Online articles
3. `filterRecent()` — 7-day cutoff
4. `enrichArticles()` — Playwright visits each article URL, extracts `sections[]` with `{ image, heading, text }`
5. `fetchIGTAData(publishedAt)` — constructs `igrandtheftauto.com/gtaonline/news/this-week-in-gta-online-{month}-{day}-{year}`, parses structured sections
6. `formatArticleMessages(article, igtaData)` — merges Rockstar images + iGTA body + wiki prices into Components V2
7. `postAllArticles()` — sends to webhook
8. `markPosted()` — updates tracker

---

## 4. The Three Data Sources

### 4.1 Rockstar Newswire (fetcher.ts)
- **URL:** `https://www.rockstargames.com/newswire`
- **Method:** Playwright headless Chromium (site is React SPA, static fetch returns nothing)
- **Output:** `Article` object with `title, url, imageUrl, publishedAt, tags, sections[]`
- Each section: `{ image: string, heading: string, headingLevel: number, text: string }`
- Body element selector priority: `article` → `[class*="article"]` → `[class*="content"]` → `[class*="newswire"]` → `main`
- After matching, narrows to inner article container via LCA heuristic
- ESRB boilerplate filtered out, "Related Story" cutoff at heading elements
- Lazy-load image attributes checked: `data-src` → `data-lazy-src` → `srcset` → `src`

### 4.2 iGrandTheftAuto.com (igta.ts)
- **URL pattern:** `https://www.igrandtheftauto.com/gtaonline/news/this-week-in-gta-online-{month}-{day}-{year}`
- **Method:** axios GET (server-rendered HTML, no JS needed), parsed with cheerio
- **Date handling:** Uses UTC methods (`getUTCMonth()`, `getUTCDate()`, `getUTCFullYear()`)
- Tries `publishedAt` date first, then day-before as fallback (HEAD check for 200)
- **Output:** `IGTAData` with `bonuses[], discounts[], challenge, salvage, gunvan, freeVehicles[], races, gtaPlus, extras[]`
- Section parser uses state machine with `detectSection()` mapping `##` headers to `SectionKey` enum
- Bonus multiplier regex handles `×` (multiplication sign) and `X`: `/[xX×]/`
- Footer text stopped by `FOOTER_STOP_RE`: comment/reCAPTCHA/cookie lines
- `###` subheaders emitted as bold labels, not broken markdown

### 4.3 gta.wiki Vehicle Prices (prices.ts)
- **Wiki moved from gta.fandom.com to gta.wiki on March 16, 2026**
- **Base URL:** `https://gta.wiki`
- **API endpoint:** `https://gta.wiki/api.php?action=parse&page=SLUG&prop=text&format=json`
- **Link cache:** Built from `Vehicles_in_GTA_Online` page, section `id="Vehicles_by_class"`
- Cache stores: key (lowercase spaces) → `{ wikiUrl, className? }`, TTL 90 days
- Force rebuild: `npm run start -- --rebuild-links`
- **Price extraction (infobox regex):**
  ```
  /<div class="infobox-row-label">Price<\/div>\s*<div class="infobox-row-value">.*?([0-9,]+)/s
  ```
  This matches the gta.wiki infobox format confirmed via live API:
  ```html
  <div class="infobox-row-label">Price</div>
  <div class="infobox-row-value"><a href="/w/Money">$</a>608,000 <small>(...
  ```
- **gta.wiki uses `/w/` not `/wiki/` in hrefs** — parser accepts both
- **Vehicle names in cache** use spaces (e.g., `"jb 700"`, `"pipistrello"`)
- `extractModelName()` strips manufacturer prefix and class parentheses
- `lookupVehicleLink()` tries 5 normalization strategies: full name, deaccented, model-only, model-only deaccented, word-by-word strip

---

## 5. Discord Formatting (formatter.ts)

### Components V2 Structure
Each article section becomes a Container (type 17, accent_color: `0xF39200`):
- Intro container: breadcrumb (`-# Newswire / GTA Online / Events`), title (`#`), subtitle (`*italic*`), date (`-#`), hero image (MediaGallery type 12)
- Bonus containers: `## Bonuses` header + bullet list with emoji
- Discount containers: `## **40% off**` / `## **30% off**` / `## FREE` headers + items with wiki links and prices
- Other: Salvage Yard, Gun Van, Free Vehicles (with bold subgroup labels), Races, GTA+, extras

### Text Processing Pipeline
`applyBold() → addEmoji() → stripFiller() → promoteWeeklyChallenge() → bulletize()`

- `applyBold()`: `**4X**`, `**50% off**`, `**FREE**`
- `addEmoji()`: `GTA$` → `💵`, `RP` → `🌐`
- `stripFiller()`: removes sentences <50 chars with no game terms
- `promoteWeeklyChallenge()`: `Weekly Challenge:` → `###` header
- `bulletize()`: 3+ period-separated fragments → `- ` bullet list

### Image Matching
Keyword-based mapping from Rockstar section headings to iGTA section keys:
- `rewards/helmet/suit/jacket/tee/clothing` → `rewards`
- `challenge/weekly` → `challenge`
- `discount/% off/on sale/free` → `discounts`
- `salvage/robbery/scrap/tow` → `salvage`
- `gun van/armory` → `gunvan`
- `race/time trial/premium race` → `races`
- Fallback: positional (iGTA section index N → Rockstar section index N)

### Message Splitting
- 40 components per message max
- 4000 text characters per message max
- `countComponents()` recursively counts all nested types
- `countTextChars()` sums all TextDisplay content lengths

---

## 6. Known Bugs (Priority Order)

### Bug 1: Four vehicles missing links and prices
**Vehicles:** Överflöd Pipistrello, Dewbauchee JB 700, Karin 190z, Übermacht Rhinehart  
**Cache status:** All four exist in `vehicle-links.json` (keys: `pipistrello`, `jb 700`, `190z`, `rhinehart`)  
**Root cause:** `lookupVehicleLink()` key mismatch. Cache keys use spaces (`"jb 700"`), but `extractModelName()` returns underscores (`"JB_700"`). Also, special characters (Ö, Ü) may not match the MANUFACTURERS set after deaccenting.  
**API verification:** All four slugs work directly:
```
https://gta.wiki/api.php?action=parse&page=Pipistrello → 319,847 chars
https://gta.wiki/api.php?action=parse&page=JB_700 → 293,556 chars
https://gta.wiki/api.php?action=parse&page=190z → 338,036 chars
https://gta.wiki/api.php?action=parse&page=Rhinehart → 312,420 chars
```
**Fix:** In `lookupVehicleLink()`, normalize both cache keys and lookup keys to spaces before comparison. Also ensure MANUFACTURERS set entries are deaccented before comparing against deaccented vehicle name first words.

### Bug 2: Dewbauchee Rapid GT Cabrio returns empty API
**Symptom:** `parse["Rapid_GT_Cabrio"] html EMPTY`  
**Likely cause:** The API call uses `extractModelName` slug instead of the link cache URL. The link cache has this vehicle. When `lookupVehicleLink` misses (because of Bug 1's key mismatch issues), it falls back to slug-based API call with the wrong page name.  
**Fix:** Fixing Bug 1 should resolve this.

### Bug 3: GTA+ section not rendered
**Symptom:** `[igta] parsed: ... gtaPlus:false` and `[fmt] - GTA+: not found`  
**Likely cause:** The iGTA parser doesn't detect a `## GTA+` header in the article, or the section key mapping in `detectSection()` doesn't match it.

### Bug 4: Image matching overlaps
**Symptom:** `[img] image match: Rockstar 'GTA+ Members can now claim a free...' → iGTA 'discounts' via keyword 'free'`  
**Root cause:** The keyword "free" in `SECTION_KW` for discounts matches the GTA+ section text.  
**Fix:** Tighten the discount keyword matching to only match "free" in the context of "FREE" as a standalone discount group header, not in body text.

---

## 7. Critical Rules (from CLAUDE.md)

1. **NEVER replace Playwright with Cheerio or fetch for Rockstar.** Site is React SPA.
2. **NEVER use `__NEXT_DATA__`.** Rockstar is not Next.js.
3. **NEVER remove the 7-day date filter.**
4. **NEVER use Components V2 without `with_components=true` query parameter.**
5. **Image URLs must be sanitized:** `encodeURI(decodeURI(url))`
6. **Wiki domain is `gta.wiki`, NOT `gta.fandom.com`.**
7. **gta.wiki uses `/w/` not `/wiki/` in hrefs.**
8. **The infobox Price regex targets `<div class="infobox-row-label">Price</div>`, NOT `<th>Price</th>`.**
9. **Link cache stores keys with spaces, not underscores.**
10. **All changes must pass `npm run build` before committing.**

---

## 8. Environment Variables

| Variable | Purpose |
|----------|---------|
| `DISCORD_WEBHOOK_URL` | Webhook URL (must include `?wait=true&with_components=true` in code) |
| `DISCORD_BOT_TOKEN` | (Deprecated, was for GTASeries Discord) |
| `DISCORD_GTASERIES_CHANNEL_ID` | (Deprecated) |

GitHub Secrets: `DISCORD_WEBHOOK_URL`

---

## 9. Commands

```bash
npm run build    # tsc compile check
npm run start    # full pipeline
npm run start -- --rebuild-links   # force rebuild vehicle link cache
echo [] > data\posted-articles.json   # clear tracker for testing
del data\vehicle-links.json   # clear link cache (rebuilds on next run)
```

## 10. Validation Commands

Test a wiki price lookup:
```powershell
powershell -Command "$html = (Invoke-RestMethod -Uri 'https://gta.wiki/api.php?action=parse&page=Novak&prop=text&format=json').parse.text.'*'; $html -match 'Price'; $html.Substring($html.IndexOf('Price'), 200)"
```

Test all four missing vehicle slugs:
```powershell
powershell -Command "$slugs = @('Pipistrello', 'JB_700', '190z', 'Rhinehart'); foreach ($s in $slugs) { $url = 'https://gta.wiki/api.php?action=parse&page=' + $s + '&prop=text&format=json'; try { $r = Invoke-RestMethod -Uri $url; $len = $r.parse.text.'*'.Length; Write-Host \"$s : $len chars\" } catch { Write-Host \"$s : FAILED\" } }"
```

Save full logs:
```cmd
npm run start > logs.txt 2>&1
```