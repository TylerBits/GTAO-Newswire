import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import type { Article } from './fetcher';

const TRACKER_PATH = join(process.cwd(), 'data', 'posted-articles.json');

function loadPosted(): string[] {
  if (!existsSync(TRACKER_PATH)) return [];
  try {
    return JSON.parse(readFileSync(TRACKER_PATH, 'utf-8')) as string[];
  } catch {
    return [];
  }
}

export function filterNew(articles: Article[]): Article[] {
  const posted = new Set(loadPosted());
  return articles.filter((a) => !posted.has(a.url));
}

export function markPosted(urls: string[]): void {
  const existing = loadPosted();
  const updated = [...new Set([...existing, ...urls])];
  mkdirSync(dirname(TRACKER_PATH), { recursive: true });
  writeFileSync(TRACKER_PATH, JSON.stringify(updated, null, 2));
  console.log(`Tracker updated: ${updated.length} total posted URLs`);
}
