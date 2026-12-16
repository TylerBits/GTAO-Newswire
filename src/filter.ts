import type { Article } from './fetcher';

const GTAO_PATTERNS = [
  'gta online',
  'grand theft auto online',
  'gtaonline',
  'weekly update',
  'double rewards',
  'bonus gta',
  'gta$ and rp',
  'prime gaming benefits',
  'this week in',
];

export function isGTAOnline(article: Pick<Article, 'title' | 'tags'>): boolean {
  const titleLower = article.title.toLowerCase();
  const tagsLower = article.tags.map((t) => t.toLowerCase());
  const combined = [titleLower, ...tagsLower].join(' ');
  return GTAO_PATTERNS.some((pattern) => combined.includes(pattern));
}

export function filterGTAOnline(articles: Article[]): Article[] {
  return articles.filter(isGTAOnline);
}

export function filterRecent(articles: Article[], daysBack = 8): Article[] {
  const cutoff = Date.now() - daysBack * 24 * 60 * 60 * 1000;
  return articles.filter((a) => {
    const ts = new Date(a.publishedAt).getTime();
    // If date is invalid or in the future buffer, include it
    if (isNaN(ts)) return true;
    return ts >= cutoff;
  });
}
