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
  sections?: ArticleSection[];
  allImages?: string[];
}

const BASE_URL = 'https://www.rockstargames.com';
const NEWSWIRE_URL = `${BASE_URL}/newswire?tag_id=702`; // 702 = GTA Online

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
    await page.waitForSelector('a[href^="/newswire/article/"]', { timeout: 20000 });
  } catch {
    console.log('Timed out waiting for article links.');
    console.log('Page title:', await page.title());
    return [];
  }

  return page.evaluate((baseUrl) => {
    const seen = new Set<string>();
    const results: Article[] = [];

    document.querySelectorAll<HTMLAnchorElement>('a[href^="/newswire/article/"]').forEach((link) => {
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

      const headingEl = card.querySelector('h1,h2,h3,h4,h5');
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

      const label = card.querySelector('time')?.previousElementSibling?.textContent?.trim();
      if (label) tags.push(label);

      results.push({ title, url, excerpt, imageUrl, publishedAt, tags });
    });

    return results;
  }, BASE_URL) as Promise<Article[]>;
}

async function scrapeArticlePage(page: Page, article: Article): Promise<Article> {
  try {
    await page.goto(article.url, { waitUntil: 'networkidle', timeout: 40000 });

    // Scroll to trigger lazy-load, then wait for paragraph content to confirm render
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(1500);
    try {
      await page.waitForSelector('main p, article p, [class*="article"] p', { timeout: 12000 });
    } catch { /* ok if timeout — proceed anyway */ }

    const content = await page.evaluate((esrbSignals: string[]) => {
      // Try increasingly broad selectors; prefer narrow article-body over whole main
      const BODY_SELECTORS = [
        '[class*="article-body"]',
        '[class*="article-content"]',
        '[class*="post-body"]',
        '[class*="post-content"]',
        '[class*="entry-content"]',
        '[class*="news-body"]',
        '[class*="article__body"]',
        '[class*="article__content"]',
        '[data-module="article"]',
        '[class*="post-detail"]',
        'article',           // article element before broad newswire wrapper
        '[class*="newswire"]',
        'main',
      ];

      let bodyEl: HTMLElement | null = null;
      let matchedSelector = '';
      for (const sel of BODY_SELECTORS) {
        bodyEl = document.querySelector<HTMLElement>(sel);
        if (bodyEl) { matchedSelector = sel; break; }
      }

      if (!bodyEl) {
        return {
          sections: [] as { image: string | null; text: string }[],
          allImages: [] as string[],
          matchedSelector: 'none',
          previewText: '',
        };
      }

      // If we matched a broad selector, try to narrow to actual article body within it
      const NARROW_SELECTORS = [
        '[class*="article-body"]', '[class*="post-body"]', '[class*="post-content"]',
        '[class*="entry-content"]', '[class*="story-body"]', '[class*="content-body"]',
        '[class*="article__body"]', 'article',
      ];
      if (!['article', '[class*="article-body"]'].includes(matchedSelector)) {
        for (const narrow of NARROW_SELECTORS) {
          const narrowed: HTMLElement | null = (bodyEl as HTMLElement).querySelector<HTMLElement>(narrow);
          if (narrowed && narrowed !== bodyEl) {
            bodyEl = narrowed;
            matchedSelector = `${matchedSelector} > ${narrow}`;
            break;
          }
        }

        // Named selectors failed — use paragraph-LCA heuristic to find the actual article container.
        // Find the lowest common ancestor of the first substantial paragraphs in the body;
        // that element is almost certainly the article content div regardless of class names.
        if (!matchedSelector.includes(' > ')) {
          const SKIP_LCA = 'nav, header, footer, aside, script, style, noscript';
          const pCandidates = Array.from(
            (bodyEl as HTMLElement).querySelectorAll('p'),
          ).filter((p) => !p.closest(SKIP_LCA) && (p.textContent ?? '').trim().length > 60);

          if (pCandidates.length >= 2) {
            const targets = pCandidates.slice(0, Math.min(5, pCandidates.length));
            const rootEl = bodyEl as HTMLElement;
            let anc: HTMLElement | null = targets[0].parentElement;
            while (anc && anc !== rootEl) {
              if (targets.every((p) => anc!.contains(p))) {
                bodyEl = anc;
                matchedSelector = `${matchedSelector} > lca(${targets.length}p)`;
                break;
              }
              anc = anc.parentElement;
            }
          }
        }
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
        // Try data attrs first (lazy load), then srcset first entry, then src
        const dataSrc =
          img.getAttribute('data-src') ??
          img.getAttribute('data-lazy-src') ??
          img.getAttribute('data-original');
        if (dataSrc && dataSrc.startsWith('http')) return dataSrc;

        const srcset = img.getAttribute('srcset');
        if (srcset) {
          // Pick the last entry (usually highest resolution)
          const last = srcset.split(',').pop()?.trim().split(' ')[0];
          if (last && last.startsWith('http')) return last;
        }

        const src = img.getAttribute('src');
        return src && src.startsWith('http') ? src : null;
      }

      const safeBody = bodyEl as HTMLElement;
      const previewText = (safeBody.innerText ?? safeBody.textContent ?? '').slice(0, 500).replace(/\n/g, ' ');

      // Flat querySelectorAll approach: finds content regardless of nesting depth.
      // Skip elements inside nav/header/footer/aside via closest().
      // Remove descendants of other matched elements to avoid double-processing.
      const SKIP_ANCESTORS = 'nav, header, footer, aside, script, style, noscript';
      const allElems = Array.from(
        safeBody.querySelectorAll('h1, h2, h3, h4, h5, p, img, figure, picture, ul, ol'),
      ).filter((el) => !el.closest(SKIP_ANCESTORS));

      const elements = allElems.filter(
        (el) => !allElems.some((other) => other !== el && other.contains(el)),
      );

      for (const el of elements) {
        if (done) break;

        const tag = el.tagName.toLowerCase();
        const childText = (el.textContent ?? '').trim();
        const childLower = childText.toLowerCase();

        if (isEsrb(childLower)) continue;

        if (['h1', 'h2', 'h3', 'h4', 'h5'].includes(tag)) {
          const ownText = Array.from(el.childNodes)
            .filter((n) => n.nodeType === Node.TEXT_NODE)
            .map((n) => n.textContent ?? '')
            .join('').trim().toLowerCase();
          if (ownText.length < 100 && /^related stor/i.test(ownText)) {
            done = true; break;
          }
          const level = parseInt(tag[1], 10);
          if (childText) currentLines.push(level === 1 ? `# ${childText}` : `## ${childText}`);
        } else if (tag === 'img') {
          const src = getImgSrc(el);
          if (src) { flushSection(); currentImage = src; }
        } else if (tag === 'figure' || tag === 'picture') {
          const source = el.querySelector('source');
          const srcset = source?.getAttribute('srcset');
          if (srcset) {
            const last = srcset.split(',').pop()?.trim().split(' ')[0];
            if (last && last.startsWith('http')) { flushSection(); currentImage = last; }
          } else {
            const img = el.querySelector('img');
            if (img) {
              const src = getImgSrc(img);
              if (src) { flushSection(); currentImage = src; }
            }
          }
        } else if (tag === 'p') {
          const img = el.querySelector('img');
          if (img) {
            const src = getImgSrc(img);
            if (src) { flushSection(); currentImage = src; }
          } else if (childText && !isEsrb(childLower)) {
            currentLines.push(childText);
          }
        } else if (tag === 'ul' || tag === 'ol') {
          Array.from(el.querySelectorAll('li')).forEach((li) => {
            const t = li.textContent?.trim();
            if (t && !isEsrb(t.toLowerCase())) currentLines.push(`• ${t}`);
          });
        }
      }

      flushSection();

      const allImages: string[] = [];
      safeBody.querySelectorAll('img').forEach((img) => {
        const src = getImgSrc(img);
        if (src && !allImages.includes(src)) allImages.push(src);
      });

      return { sections, allImages, matchedSelector, previewText };
    }, ESRB_SIGNALS);

    console.log(`  Body selector: ${content.matchedSelector}, sections: ${content.sections.length}, images: ${content.allImages.length}`);
    if (content.sections.length === 0) {
      console.log(`  bodyEl preview: "${content.previewText}"`);
    }

    const articleDate = await page.evaluate(() => {
      const t = document.querySelector<HTMLTimeElement>('time[datetime]');
      return t?.getAttribute('datetime') ?? null;
    });

    const heroImage =
      article.imageUrl ??
      content.sections.find((s) => s.image)?.image ??
      content.allImages[0] ??
      null;

    return {
      ...article,
      publishedAt: articleDate ?? article.publishedAt,
      imageUrl: heroImage,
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
