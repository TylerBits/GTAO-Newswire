````md id="gtao-weekly-bot-project-instructions"
# GTAO Weekly Bot — Project Instructions

## What This Is

GitHub Actions bot that scrapes Rockstar Newswire for GTA Online weekly update articles and posts rich Discord messages using Components V2. Runs Thursday 05:10 AM EDT (`cron: '10 9 * * 4'` UTC). Serverless, workflow runs, posts, exits. No persistent server.

- **Repo:** github.com/TylerBits/GTAO-Newswire
- **Language:** TypeScript
- **Entry point:** `src/index.ts`
- **Package manager:** npm

## Stack

- **Runtime:** Node.js 20 + TypeScript (`ts-node` for execution)
- **Scraping:** Playwright headless Chromium (Rockstar's site is a React SPA, `fetch` won't work)
- **Discord:** Webhook POST with `{ flags: 32768, components: [...] }` – Components V2 supported on incoming webhooks
- **Scheduling:** GitHub Actions cron + `workflow_dispatch` for manual runs
- **Deduplication:** `data/posted-articles.json`, array of posted URLs committed back to repo after each run with `[skip ci]`

## File Map

```txt
src/
├── index.ts       — orchestrator: fetch → filter → dedupe → enrich → format → post → track
├── fetcher.ts     — Playwright scraper: listing page + per-article full body enrichment
├── filter.ts      — GTA Online tag/title pattern match; filterRecent(7 days)
├── tracker.ts     — read/write data/posted-articles.json
├── formatter.ts   — builds Components V2 JSON from Article sections
└── poster.ts      — POSTs components array to Discord webhook, 1500ms rate limit between messages
data/
└── posted-articles.json   — array of posted URLs (committed by CI bot, never delete)
.github/workflows/
└── weekly-news.yml        — schedule + manual trigger; installs Playwright; commits tracker
```

## Commands

```bash
npm run build    # tsc compile check — always run before committing
npm run start    # run bot locally (requires .env with DISCORD_WEBHOOK_URL)
npm run lint     # eslint src
npx playwright install chromium --with-deps  # CI-only: installs Chromium browser
```

## Secrets & Environment

- `DISCORD_WEBHOOK_URL`, set in GitHub repo → Settings → Secrets → Actions
- Local dev: `.env` file in project root (never commit, listed in `.gitignore`)

## Discord Output Format (Components V2)

The bot now uses Components V2 (message flag `32768`). The payload sent to the webhook is `{ flags: 32768, components: [...] }`. `content` and `embeds` fields are omitted.

### Per-article section structure

Each article section is wrapped in a **Container** (type 17) with accent color `0xF39200` (Rockstar orange). Inside:

- A **Section** (type 9) with a **Thumbnail** (type 11) as accessory and the section's text in one or more **Text Display** (type 10) components.
- Optionally a **Media Gallery** (type 12) for additional full-width images.
- For GTA+ sections: an **Action Row** (type 1) containing a **Button** (type 2, style 5, URL to GTA+ page, label "Learn more and sign up at the GTA+ site.", emoji ⭐).

### Breadcrumb, title, date

These are presented as separate Text Display blocks at the top of the first Container:

```jsonc
{ "type": 10, "content": "-# Newswire / GTA Online / Events" },
{ "type": 10, "content": "# Article Title" },
{ "type": 10, "content": "*Subtitle*" },
{ "type": 10, "content": "-# May 14, 2026" }
```

### Body text formatting

- `cleanTitle()` strips "GTA Online: " / "Grand Theft Auto Online: " prefix and date patterns.
- Breadcrumb derived from `article.tags`.
- Subtitle (if present) rendered as italicized markdown.
- Headings become `## Section heading` (or `###` for deeper levels).
- Bold formatting applied to multipliers (`4X` → `**4X**`) and discounts (`50% off` → `**50% off**`).
- No character limit per Text Display, but message overall limit is 40 components.

### Images

- Section thumbnail: `accessory.media.url` set to the section's image.
- Additional full-width images: placed in a `Media Gallery` (type 12) after the Section.
- Image URLs: sanitize with `encodeURI(decodeURI(url))` before use.

### Fallback

When `sections.length === 0`, a minimal Components V2 message is posted containing the breadcrumb, title, date, and a link to the article. **This fallback must always be preserved.**

### Legacy Embed Format

The previous version of the bot used Discord embeds. That code has been removed. Embed limitations (image always below description, no buttons) no longer apply.

## Components V2 Confirmed Working on Webhooks

A third-party tool successfully posted the exact desired Container + Section + Thumbnail + Media Gallery + Button payload to this webhook. Components V2 is supported on incoming webhooks. The earlier `50006` errors were caused by payload formatting mistakes, not a platform restriction.

## Scraping Notes (fetcher.ts)

### Technology & Rationale

- **Playwright only.** Rockstar Newswire is a React SPA. Static HTTP/Cheerio/`fetch` returns 0 articles. This is non-negotiable.
- Playwright waits for `networkidle` and scrolls to trigger lazy-load images.
- Listing page: `https://www.rockstargames.com/newswire`
- Each article URL is visited individually to extract full body content.

### Body Element Selection (priority order, first match wins)

1. `[class*="article-body"]`
2. `article`
3. `[class*="article"]`
4. `[class*="content"]`
5. `[class*="newswire"]`
6. `main`

After matching a broad selector, the code attempts to narrow to the inner article body within it. The last observed match in CI was `[class*="newswire"]`, this is an outer wrapper and contributes to the `sections: 0` issue.

### Content Walker

- Flat `querySelectorAll('h1,h2,h3,h4,h5,p,img,figure,picture,ul,ol')` on the matched body element
- Filters out elements inside `nav,header,footer,aside,script,style,noscript` via `closest()`
- Stops at heading elements containing "related stor" (case-insensitive, headings only, **not** any element, to avoid false positives on class names)
- ESRB boilerplate skipped: elements containing "blood and gore", "in-game purchases", "users interact", "strong language", "strong sexual content", "use of drugs"

### Image Extraction

- Check `data-src` → `data-lazy-src` → `data-original` first (lazy load attributes)
- Then `srcset` last entry (highest resolution)
- Then `src`
- Final URL: `encodeURI(decodeURI(url))` for Discord compatibility

### Debug Logging

- `console.log` inside `page.evaluate()` runs in the **browser context**, not visible in Node.js logs. Return debug data in the evaluate return value instead.
- When sections extraction fails, the fetcher logs:

```txt
Body selector matched: <selector>, sections: N, images: N
bodyEl preview: "<first 500 chars of matched element text>"
```

- Use this output to diagnose which element was matched and whether it contains article content or just a wrapper.

### Data Structures

```ts
interface Article {
  title: string;
  url: string;
  imageUrl: string;       // hero image from listing page
  publishedAt: string;
  tags: string[];
  sections: Section[];
}

interface Section {
  image?: string;          // image URL for this section
  heading?: string;
  headingLevel?: number;   // 1 = h1, 2 = h2, etc.
  text: string;            // body text for this section
}
```

## Filtering (filter.ts)

- Only articles whose `tags` include **"GTA Online"** AND at least one of: `"Bonuses"`, `"Discounts"`, `"Weekly Update"`, `"Events"`
- Only articles published within the last **7 days**
- Deduplication: any article whose URL exists in `data/posted-articles.json` is skipped

## Deduplication (tracker.ts)

- `data/posted-articles.json` stores an array of posted article URLs
- GitHub Actions commits it back after each run with `[skip ci]` to avoid re-triggering the workflow
- If re-posting is needed for testing: clear the file to `[]` and push
- **Always `git pull --rebase origin main` before local changes**, CI may have committed the file ahead of you

## CI Schedule

```yaml
cron: '10 9 * * 4'   # Thursday 09:10 UTC = 05:10 AM EDT
```

If clocks fall back to EST (UTC-5): change to `'10 10 * * 4'`. Node 20 actions are deprecated, migrate to Node 24 before September 2026.

## Known Issues

### 1. Sections Always 0, Images Always 18

**Root cause:** The body selector often matches `[class*="newswire"]`, an outer wrapper containing many navigation/thumbnail images (18) and very little article text. The article's actual body is buried inside multiple nested `<div>`s. The flat `querySelectorAll` approach cannot properly reassemble the intended image→text sections because it flattens the DOM too aggressively.

**Fix direction:** The scraper must first locate the **inner article container** (the element directly containing heading + article body blocks), then walk only that container's children. Use the `bodyEl preview` debug log to verify which element was matched and what content it contains.

### 2. Title Concatenation (Resolved)

The listing page's heading element concatenates category + date + title (e.g., "GTA OnlineMay 14, 2026Buckle Up..."). The fix extracts the longest child text that isn't a date string. `cleanTitle()` handles stripping prefixes and date patterns. If this recurs, check `fetcher.ts` title extraction logic.

## Critical Rules for Claude

1. **NEVER replace Playwright with Cheerio or plain fetch.** Rockstar's site is a client-side React SPA.
2. **NEVER use `__NEXT_DATA__`.** Rockstar is not Next.js. This was tried and failed on attempt #2.
3. **NEVER remove the 7-day date filter.** Without it, clearing the tracker floods the channel with all 13 GTA Online articles.
4. **NEVER remove the sections=0 fallback message.** It's the safety net that ensures something always posts.
5. **DO NOT change the body element selector priority order.**
6. **Images can now appear above text using Components V2 Media Gallery (type 12) or Section+Thumbnail (type 9).** The old embed limitation no longer applies.
7. **Image URLs must be sanitized:** `encodeURI(decodeURI(url))` before sending to Discord.
8. **All changes must pass `npm run build` before committing.** TypeScript compilation errors must be fixed.
9. **Do not delete or overwrite entire files.** Fix only the problematic part.
10. **`console.log` in `page.evaluate()` is invisible.** Return debug data as part of the evaluate return value.
11. **Always `git pull --rebase` before pushing**, CI commits the tracker file after each run.
12. **The "related stor" check must only fire on heading-like elements**, never on class names or generic elements.
````
