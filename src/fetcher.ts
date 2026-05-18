import { chromium, type Page } from 'playwright';

export interface ArticleSection {
  image: string | null;
  text: string;
}

export interface Article {
  title: string;
  url: string;
  excerpt: string;
  imageUrl: string | null;
  publishedAt: string;
  tags: string[];
  breadcrumb?: string;
  sections?: ArticleSection[];
  allImages?: string[];
}

const BASE_URL = 'https://www.rockstargames.com';
const NEWSWIRE_URL = `${BASE_URL}/newswire`;

const BLOCK_RESOURCES = '**/*.{woff,woff2,ttf,mp4,webm}';

// Text that indicates ESRB/ratings boilerplate — skip any element containing these
const ESRB_SIGNALS = [
  'blood and gore',
  'intense violence',
  'in-game purchases',
  'users interact',
  'strong language',
  'strong sexual content',
  'use of drugs and alcohol',
  'mature humor',
];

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
        let best = '';
        headingEl.querySelectorAll('span,a,strong,em,div').forEach((child) => {
          const t = (child.textContent ?? '').trim();
          if (/^[A-Z][a-z]+ \d{1,2},?\s*\d{4}$/.test(t)) return;
          if (t.length > best.length) best = t;
        });
        if (best.length >= 10) {
          title = best;
        } else {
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
  }, BASE_URL) as Promise<Article[]>;
}

async function scrapeArticlePage(page: Page, article: Article): Promise<Article> {
  try {
    await page.goto(article.url, { waitUntil: 'networkidle', timeout: 40000 });

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(800);

    const content = await page.evaluate((esrbSignals: string[]) => {
      const bodyEl =
        document.querySelector<HTMLElement>('[class*="article-body"]') ??
        document.querySelector<HTMLElement>('[class*="article-content"]') ??
        document.querySelector<HTMLElement>('[class*="post-body"]') ??
        document.querySelector<HTMLElement>('[class*="post-content"]') ??
        document.querySelector<HTMLElement>('[class*="entry-content"]') ??
        document.querySelector<HTMLElement>('[class*="news-body"]') ??
        document.querySelector<HTMLElement>('article') ??
        document.querySelector<HTMLElement>('main');

      if (!bodyEl) {
        return {
          sections: [] as { image: string | null; text: string }[],
          allImages: [] as string[],
          breadcrumb: '',
        };
      }

      const sections: { image: string | null; text: string }[] = [];
      let currentImage: string | null = null;
      let currentLines: string[] = [];
      let done = false;

      function isEsrb(text: string): boolean {
        const lower = text.toLowerCase();
        return esrbSignals.some((sig) => lower.includes(sig));
      }

      function flushSection() {
        const text = currentLines.join('\n\n').trim();
        if (currentImage !== null || text) {
          sections.push({ image: currentImage, text });
        }
        currentImage = null;
        currentLines = [];
      }

      function getImgSrc(img: Element): string | null {
        return (
          img.getAttribute('data-src') ??
          img.getAttribute('data-lazy-src') ??
          img.getAttribute('data-original') ??
          img.getAttribute('src') ??
          null
        );
      }

      function handleImg(el: Element): boolean {
        const src = getImgSrc(el);
        if (src && src.startsWith('http')) {
          flushSection();
          currentImage = src;
          return true;
        }
        return false;
      }

      function walk(el: Element) {
        for (const child of Array.from(el.children)) {
          if (done) return;

          const tag = child.tagName.toLowerCase();
          const childText = (child.textContent ?? '').trim();
          const childLower = childText.toLowerCase();

          // Stop at "related story/stories/content" sections
          if (
            childLower.includes('related stor') ||
            childLower === 'related' ||
            child.getAttribute('class')?.toLowerCase().includes('related')
          ) {
            done = true;
            return;
          }

          // Skip ESRB ratings boilerplate
          if (isEsrb(childLower)) continue;

          if (tag === 'img') {
            handleImg(child);
          } else if (tag === 'figure' || tag === 'picture') {
            const img = child.querySelector('img');
            if (img) handleImg(img);
          } else if (['h1', 'h2', 'h3', 'h4', 'h5'].includes(tag)) {
            const t = child.textContent?.trim();
            if (t) {
              const level = parseInt(tag[1], 10);
              currentLines.push(level <= 2 ? `# ${t}` : `## ${t}`);
            }
          } else if (tag === 'p') {
            const img = child.querySelector('img');
            if (img) {
              handleImg(img);
            } else {
              const t = child.textContent?.trim();
              if (t && !isEsrb(t.toLowerCase())) currentLines.push(t);
            }
          } else if (tag === 'ul' || tag === 'ol') {
            Array.from(child.querySelectorAll('li')).forEach((li) => {
              const t = li.textContent?.trim();
              if (t && !isEsrb(t.toLowerCase())) currentLines.push(`• ${t}`);
            });
          } else if (!['script', 'style', 'noscript', 'nav', 'header', 'footer'].includes(tag)) {
            walk(child);
          }
        }
      }

      walk(bodyEl);
      flushSection();

      // Scrape breadcrumb navigation (e.g. "Newswire / GTA Online / Content Updates")
      let breadcrumb = '';
      const bcEl =
        document.querySelector('[class*="breadcrumb"],[class*="Breadcrumb"],[class*="page-path"],[class*="pagePath"]') ??
        document.querySelector('nav[aria-label*="breadcrumb" i]') ??
        document.querySelector('nav ol') ??
        document.querySelector('nav ul');

      if (bcEl) {
        const links = Array.from(bcEl.querySelectorAll('a'));
        if (links.length >= 2) {
          breadcrumb = links
            .map((a) => a.textContent?.trim())
            .filter(Boolean)
            .join(' / ');
        }
      }

      const allImages: string[] = [];
      bodyEl.querySelectorAll('img').forEach((img) => {
        const src = getImgSrc(img);
        if (src && src.startsWith('http') && !allImages.includes(src)) allImages.push(src);
      });

      return { sections, allImages, breadcrumb };
    }, ESRB_SIGNALS);

    const articleDate = await page.evaluate(() => {
      const t = document.querySelector<HTMLTimeElement>('time[datetime]');
      return t?.getAttribute('datetime') ?? null;
    });

    const heroImage =
      article.imageUrl ??
      content.sections[0]?.image ??
      content.allImages[0] ??
      null;

    return {
      ...article,
      publishedAt: articleDate ?? article.publishedAt,
      imageUrl: heroImage,
      breadcrumb: content.breadcrumb || undefined,
      sections: content.sections,
      allImages: content.allImages,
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
