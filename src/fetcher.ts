import * as cheerio from 'cheerio';

export interface Article {
  title: string;
  url: string;
  excerpt: string;
  imageUrl: string | null;
  publishedAt: string;
  tags: string[];
}

const BASE_URL = 'https://www.rockstargames.com';

const FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Cache-Control': 'no-cache',
};

function resolveUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw) return '';
  if (raw.startsWith('http')) return raw;
  if (raw.startsWith('/')) return `${BASE_URL}${raw}`;
  // bare slug — assume newswire path
  return `${BASE_URL}/newswire/${raw}`;
}

function extractImageUrl(item: Record<string, unknown>): string | null {
  const candidates = [
    item.image,
    item.thumbnail,
    item.heroImage,
    item.featuredImage,
    item.coverImage,
    item.img,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c) return c;
    if (c && typeof c === 'object') {
      const obj = c as Record<string, unknown>;
      const url = obj.url ?? obj.src ?? obj.href;
      if (typeof url === 'string' && url) return url;
    }
  }
  return null;
}

function extractTags(item: Record<string, unknown>): string[] {
  const candidates = [item.tags, item.categories, item.labels, item.topics];
  for (const c of candidates) {
    if (Array.isArray(c)) {
      return c.map((t) => (typeof t === 'string' ? t : (t as Record<string, unknown>)?.name ?? '')).filter(Boolean) as string[];
    }
  }
  return [];
}

function articlesFromArray(raw: unknown[]): Article[] {
  return raw
    .map((item) => {
      const i = item as Record<string, unknown>;
      return {
        title: String(i.title ?? i.headline ?? '').trim(),
        url: resolveUrl(i.url ?? i.slug ?? i.link ?? i.href ?? i.path ?? ''),
        excerpt: String(i.excerpt ?? i.body ?? i.description ?? i.summary ?? i.content ?? '').trim(),
        imageUrl: extractImageUrl(i),
        publishedAt: new Date(String(i.publishedAt ?? i.date ?? i.createdAt ?? i.published_at ?? Date.now())).toISOString(),
        tags: extractTags(i),
      };
    })
    .filter((a) => a.title && a.url);
}

function findArticlesInObject(obj: unknown, depth = 0): Article[] | null {
  if (depth > 6 || obj === null || typeof obj !== 'object') return null;

  if (Array.isArray(obj)) {
    if (obj.length > 0 && typeof obj[0] === 'object' && !Array.isArray(obj[0])) {
      const items = obj as Record<string, unknown>[];
      // Check if this looks like an articles array (has title + url-like field)
      if (items[0].title || items[0].headline) {
        return articlesFromArray(items);
      }
    }
    return null;
  }

  const record = obj as Record<string, unknown>;

  // Try priority keys first
  const priorityKeys = ['articles', 'newsArticles', 'posts', 'items', 'news', 'results', 'data'];
  for (const key of priorityKeys) {
    if (Array.isArray(record[key])) {
      const found = findArticlesInObject(record[key], depth + 1);
      if (found && found.length > 0) return found;
    }
  }

  // Recurse into other object values
  for (const val of Object.values(record)) {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const found = findArticlesInObject(val, depth + 1);
      if (found && found.length > 0) return found;
    }
  }

  return null;
}

async function fetchViaNextData(): Promise<Article[]> {
  const response = await fetch(`${BASE_URL}/newswire`, { headers: FETCH_HEADERS });

  if (!response.ok) {
    console.log(`HTML fetch returned ${response.status}`);
    return [];
  }

  const html = await response.text();
  const $ = cheerio.load(html);

  const nextDataScript = $('#__NEXT_DATA__').html();
  if (!nextDataScript) {
    console.log('__NEXT_DATA__ not found — site may not be Next.js or structure changed');
    return [];
  }

  let nextData: unknown;
  try {
    nextData = JSON.parse(nextDataScript);
  } catch {
    console.log('Failed to parse __NEXT_DATA__ JSON');
    return [];
  }

  const pageProps = (nextData as Record<string, unknown>)?.props as Record<string, unknown>;
  console.log('__NEXT_DATA__ top-level keys:', Object.keys((nextData as Record<string, unknown>) ?? {}));
  console.log('pageProps keys:', Object.keys(pageProps?.pageProps as object ?? {}));

  const articles = findArticlesInObject(pageProps?.pageProps);

  if (!articles || articles.length === 0) {
    console.log('Could not locate articles array in __NEXT_DATA__. Full pageProps dump:');
    console.log(JSON.stringify(pageProps?.pageProps, null, 2).slice(0, 2000));
    return [];
  }

  console.log(`__NEXT_DATA__: found ${articles.length} articles`);
  return articles;
}

export async function fetchNewswireArticles(): Promise<Article[]> {
  console.log('Fetching Rockstar Newswire via __NEXT_DATA__...');
  return fetchViaNextData();
}
