import { chromium, type Page } from 'playwright';

export interface Article {
  title: string;
  url: string;
  excerpt: string;
  imageUrl: string | null;
  publishedAt: string;
  tags: string[];
  fullText?: string;
  allImages?: string[];
}

const BASE_URL = 'https://www.rockstargames.com';
const NEWSWIRE_URL = `${BASE_URL}/newswire`;

const BLOCK_RESOURCES = '**/*.{woff,woff2,ttf,mp4,webm}';

async function scrapeListingPage(page: Page): Promise<Article[]> {
  await page.goto(NEWSWIRE_URL, { waitUntil: 'networkidle', timeout: 60000 });

  try {
    await page.waitForSelector('a[href*="/newswire/"]', { timeout: 20000 });
  } catch {
    console.log('Timed out waiting for article links.');
    console.log('Page title:', await page.title());
    return [];
  }

  return page.evaluate((baseUrl) => {
    const seen = new Set<string>();
    const results: Article[] = [];

    document.querySelectorAll<HTMLAnchorElement>('a[href*="/newswire/"]').forEach((link) => {
      const href = link.getAttribute('href') ?? '';
      if (!href || href === '/newswire' || href === '/newswire/' || href.startsWith('#')) return;

      const url = href.startsWith('http') ? href : `${baseUrl}${href}`;
      if (seen.has(url)) return;
      seen.add(url);

      const card =
        link.closest('article') ??
        link.closest('li') ??
        link.closest('[class*="card"]') ??
        link.closest('[class*="Card"]') ??
        link.closest('[class*="item"]') ??
        link.closest('[class*="Item"]') ??
        link;

      const headingEl = card.querySelector('h1,h2,h3,h4');
      let title = '';
      if (headingEl) {
        // Heading often contains category label + date + title concatenated.
        // Find the longest child text that isn't a date string.
        let best = '';
        headingEl.querySelectorAll('span,a,strong,em,div').forEach((child) => {
          const t = (child.textContent ?? '').trim();
          if (/^[A-Z][a-z]+ \d{1,2},?\s*\d{4}$/.test(t)) return; // skip "May 14, 2026"
          if (t.length > best.length) best = t;
        });
        if (best.length >= 10) {
          title = best;
        } else {
          // Strip date patterns as fallback
          title = (headingEl.textContent ?? '')
            .replace(/[A-Z][a-z]+ \d{1,2},?\s*\d{4}/g, '')
            .trim();
        }
      }
      if (!title || title.length < 5) title = (link.textContent ?? '').trim();
      if (!title || title.length < 5) return;

      const excerpt = (card.querySelector('p')?.textContent ?? '').trim();

      const imgEl = card.querySelector<HTMLImageElement>('img');
      const imageUrl =
        imgEl?.getAttribute('data-src') ?? imgEl?.getAttribute('src') ?? null;

      const timeEl = card.querySelector('time');
      const publishedAt =
        timeEl?.getAttribute('datetime') ??
        timeEl?.textContent?.trim() ??
        new Date().toISOString();

      const tags: string[] = [];
      card
        .querySelectorAll('[class*="tag"],[class*="Tag"],[class*="category"],[class*="Category"]')
        .forEach((t) => {
          const text = t.textContent?.trim();
          if (text && text.length < 60) tags.push(text);
        });

      results.push({ title, url, excerpt, imageUrl, publishedAt, tags });
    });

    return results;
    // Type cast needed because TS doesn't see the interface inside evaluate
  }, BASE_URL) as Promise<Article[]>;
}

async function scrapeArticlePage(page: Page, article: Article): Promise<Article> {
  try {
    await page.goto(article.url, { waitUntil: 'networkidle', timeout: 40000 });

    // Scroll to trigger lazy-loaded images
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(800);

    const content = await page.evaluate(() => {
      // Find main article body — try multiple selectors
      const bodyEl =
        document.querySelector<HTMLElement>('[class*="article-body"]') ??
        document.querySelector<HTMLElement>('[class*="article-content"]') ??
        document.querySelector<HTMLElement>('[class*="post-body"]') ??
        document.querySelector<HTMLElement>('[class*="post-content"]') ??
        document.querySelector<HTMLElement>('[class*="entry-content"]') ??
        document.querySelector<HTMLElement>('[class*="news-body"]') ??
        document.querySelector<HTMLElement>('article') ??
        document.querySelector<HTMLElement>('main');

      if (!bodyEl) return { text: '', images: [] };

      // Walk DOM to build formatted text (headers bold, paragraphs plain)
      const lines: string[] = [];

      function walk(el: Element) {
        for (const child of Array.from(el.children)) {
          const tag = child.tagName.toLowerCase();
          if (['h1', 'h2', 'h3', 'h4', 'h5'].includes(tag)) {
            const t = child.textContent?.trim();
            if (t) lines.push(`**${t}**`);
          } else if (tag === 'p') {
            const t = child.textContent?.trim();
            if (t) lines.push(t);
          } else if (tag === 'ul' || tag === 'ol') {
            child.querySelectorAll('li').forEach((li) => {
              const t = li.textContent?.trim();
              if (t) lines.push(`• ${t}`);
            });
          } else if (!['script', 'style', 'noscript', 'nav', 'header', 'footer'].includes(tag)) {
            walk(child);
          }
        }
      }

      walk(bodyEl);

      // Collect all images
      const images: string[] = [];
      bodyEl.querySelectorAll('img').forEach((img) => {
        const src = img.getAttribute('data-src') ?? img.getAttribute('src') ?? '';
        if (src.startsWith('http') && !images.includes(src)) images.push(src);
      });

      return { text: lines.join('\n\n').trim(), images };
    });

    // Also update publishedAt from article page's <time> if listing didn't have a valid one
    const articleDate = await page.evaluate(() => {
      const t = document.querySelector<HTMLTimeElement>('time[datetime]');
      return t?.getAttribute('datetime') ?? null;
    });

    return {
      ...article,
      publishedAt: articleDate ?? article.publishedAt,
      fullText: content.text || article.excerpt,
      allImages: content.images,
      imageUrl: article.imageUrl ?? content.images[0] ?? null,
    };
  } catch (err) {
    console.log(`  Enrich failed for ${article.url}: ${(err as Error).message}`);
    return article;
  }
}

export async function fetchNewswireArticles(): Promise<Article[]> {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route(BLOCK_RESOURCES, (r) => r.abort());
    const articles = await scrapeListingPage(page);
    console.log(`Playwright listing: found ${articles.length} articles`);
    return articles;
  } finally {
    await browser.close();
  }
}

export async function enrichArticles(articles: Article[]): Promise<Article[]> {
  if (articles.length === 0) return articles;

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route(BLOCK_RESOURCES, (r) => r.abort());

    const enriched: Article[] = [];
    for (const article of articles) {
      console.log(`  Enriching: ${article.title}`);
      enriched.push(await scrapeArticlePage(page, article));
    }
    return enriched;
  } finally {
    await browser.close();
  }
}
