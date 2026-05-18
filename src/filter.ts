import type { Article } from './fetcher';

const GTAO_PATTERNS = [
  'gta online',
  'grand theft auto online',
  'gtaonline',
  'gta:o',
  'weekly update',
  'double rewards',
  'bonus gta',
  'gta$ and rp',
  'prime gaming benefits',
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
