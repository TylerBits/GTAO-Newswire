import { chromium } from 'playwright';

export interface Article {
  title: string;
  url: string;
  excerpt: string;
  imageUrl: string | null;
  publishedAt: string;
  tags: string[];
}

const BASE_URL = 'https://www.rockstargames.com';
const NEWSWIRE_URL = `${BASE_URL}/newswire`;

export async function fetchNewswireArticles(): Promise<Article[]> {
  const browser = await chromium.launch({ headless: true });

  try {
    const page = await browser.newPage();

    // Block images/fonts/media to speed up load — we only need HTML content
    await page.route('**/*.{png,jpg,jpeg,gif,webp,svg,woff,woff2,ttf,mp4,webm}', (route) =>
      route.abort(),
    );

    await page.goto(NEWSWIRE_URL, { waitUntil: 'networkidle', timeout: 60000 });

    // Wait for at least one article link to appear
    try {
      await page.waitForSelector('a[href*="/newswire/"]', { timeout: 20000 });
    } catch {
      console.log('Timed out waiting for article links — dumping page title and body snippet:');
      console.log('Title:', await page.title());
      const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 500));
      console.log('Body:', bodyText);
      return [];
    }

    const articles: Article[] = await page.evaluate((baseUrl) => {
      const seen = new Set<string>();
      const results: Array<{
        title: string;
        url: string;
        excerpt: string;
        imageUrl: string | null;
        publishedAt: string;
        tags: string[];
      }> = [];

      document.querySelectorAll<HTMLAnchorElement>('a[href*="/newswire/"]').forEach((link) => {
        const href = link.getAttribute('href') ?? '';
        // Skip the newswire index itself and fragment-only links
        if (!href || href === '/newswire' || href === '/newswire/' || href.startsWith('#')) return;

        const url = href.startsWith('http') ? href : `${baseUrl}${href}`;
        if (seen.has(url)) return;
        seen.add(url);

        // Walk up to find the card container
        const card =
          link.closest('article') ??
          link.closest('li') ??
          link.closest('[class*="card"]') ??
          link.closest('[class*="Card"]') ??
          link.closest('[class*="item"]') ??
          link.closest('[class*="Item"]') ??
          link;

        const headingEl = card.querySelector('h1,h2,h3,h4');
        const title = (headingEl?.textContent ?? link.textContent ?? '').trim();
        if (!title || title.length < 5) return;

        const pEl = card.querySelector('p');
        const excerpt = (pEl?.textContent ?? '').trim();

        // Prefer data-src (lazy load) over src (may be a tiny placeholder)
        const imgEl = card.querySelector<HTMLImageElement>('img');
        const imageUrl =
          imgEl?.getAttribute('data-src') ??
          imgEl?.getAttribute('src') ??
          null;

        const timeEl = card.querySelector('time');
        const publishedAt =
          timeEl?.getAttribute('datetime') ??
          timeEl?.textContent?.trim() ??
          new Date().toISOString();

        const tags: string[] = [];
        card
          .querySelectorAll('[class*="tag"],[class*="Tag"],[class*="category"],[class*="Category"],[class*="label"],[class*="Label"]')
          .forEach((t) => {
            const text = t.textContent?.trim();
            if (text && text.length < 60) tags.push(text);
          });

        results.push({ title, url, excerpt, imageUrl, publishedAt, tags });
      });

      return results;
    }, BASE_URL);

    console.log(`Playwright: found ${articles.length} articles`);
    return articles;
  } finally {
    await browser.close();
  }
}
