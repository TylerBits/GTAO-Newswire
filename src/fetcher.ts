import * as cheerio from 'cheerio';
import Parser from 'rss-parser';

export interface Article {
  title: string;
  url: string;
  excerpt: string;
  imageUrl: string | null;
  publishedAt: string;
  tags: string[];
}

const BASE_URL = 'https://www.rockstargames.com';
const RSS_URLS = [
  'https://www.rockstargames.com/feeds/news.rss',
  'https://www.rockstargames.com/feed/news.rss',
];

type RSSItem = {
  title?: string;
  link?: string;
  pubDate?: string;
  contentSnippet?: string;
  content?: string;
  categories?: string[];
  enclosure?: { url?: string };
  'media:content'?: { $?: { url?: string } };
  'media:thumbnail'?: { $?: { url?: string } };
};

async function fetchViaRSS(): Promise<Article[]> {
  const parser = new Parser<Record<string, unknown>, RSSItem>({
    customFields: {
      item: [
        ['media:content', 'media:content'],
        ['media:thumbnail', 'media:thumbnail'],
      ],
    },
  });

  for (const url of RSS_URLS) {
    try {
      const feed = await parser.parseURL(url);
      const articles: Article[] = feed.items.map((item) => {
        const mediaThumbnail = item['media:thumbnail'];
        const mediaContent = item['media:content'];
        const imageUrl =
          (mediaThumbnail && mediaThumbnail.$?.url) ??
          (mediaContent && mediaContent.$?.url) ??
          item.enclosure?.url ??
          null;

        return {
          title: item.title ?? '',
          url: item.link ?? '',
          excerpt: item.contentSnippet ?? item.content ?? '',
          imageUrl,
          publishedAt: new Date(item.pubDate ?? Date.now()).toISOString(),
          tags: item.categories ?? [],
        };
      });

      if (articles.length > 0) {
        console.log(`RSS: found ${articles.length} articles from ${url}`);
        return articles;
      }
    } catch (err) {
      console.log(`RSS fetch failed for ${url}: ${(err as Error).message}`);
    }
  }

  return [];
}

async function fetchViaHTML(): Promise<Article[]> {
  const response = await fetch(`${BASE_URL}/newswire`, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.5',
    },
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching newswire HTML`);
  }

  const html = await response.text();
  const $ = cheerio.load(html);
  const articles: Article[] = [];
  const seen = new Set<string>();

  // Primary selectors — covers likely Rockstar Next.js structure
  const cardSelectors = [
    'article',
    '[class*="ArticleCard"]',
    '[class*="article-card"]',
    '[class*="news-card"]',
    '[class*="NewsCard"]',
    '[class*="newswire-item"]',
    'li[class*="article"]',
  ].join(', ');

  $(cardSelectors).each((_, el) => {
    const $el = $(el);

    const linkEl = $el.find('a[href*="/newswire/"]').first();
    const href = linkEl.attr('href') ?? $el.closest('a[href*="/newswire/"]').attr('href');
    if (!href) return;

    const url = href.startsWith('http') ? href : `${BASE_URL}${href}`;
    if (seen.has(url)) return;
    seen.add(url);

    const title =
      $el.find('h1, h2, h3, h4').first().text().trim() ||
      $el.find('[class*="title"], [class*="Title"]').first().text().trim() ||
      linkEl.text().trim();

    if (!title) return;

    const excerpt =
      $el.find('p').first().text().trim() ||
      $el.find('[class*="excerpt"], [class*="Excerpt"], [class*="description"]').first().text().trim();

    const imgEl = $el.find('img').first();
    const imageUrl =
      imgEl.attr('src') ??
      imgEl.attr('data-src') ??
      imgEl.attr('data-lazy-src') ??
      null;

    const dateEl = $el.find('time').first();
    const publishedAt = dateEl.attr('datetime') ?? new Date().toISOString();

    const tags: string[] = [];
    $el.find('[class*="tag"], [class*="Tag"], [class*="category"], [class*="Category"]').each((_, tagEl) => {
      const text = $(tagEl).text().trim();
      if (text) tags.push(text);
    });

    articles.push({ title, url, excerpt, imageUrl, publishedAt, tags });
  });

  return articles;
}

export async function fetchNewswireArticles(): Promise<Article[]> {
  console.log('Attempting RSS fetch...');
  const rssArticles = await fetchViaRSS();
  if (rssArticles.length > 0) return rssArticles;

  console.log('RSS empty — falling back to HTML scrape...');
  return fetchViaHTML();
}
