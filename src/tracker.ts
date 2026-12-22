// One entry per GTA Online week: which messages were posted and whether it has the full list.
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { Weekly } from './sources';

const PATH = join(process.cwd(), 'data', 'posted-weeks.json');

export interface Posted {
  messageIds: string[];
  complete: boolean;
}

// A corrupt file throws on purpose: treating it as empty would repost.
function load(): Record<string, Posted> {
  return existsSync(PATH) ? (JSON.parse(readFileSync(PATH, 'utf-8')) as Record<string, Posted>) : {};
}

const DATA_PATH = join(process.cwd(), 'data', 'weekly-data.json');

/** The last good source data, so a re-post does not depend on the sources being up again. */
export function savedWeekly(week: string): Weekly | null {
  if (!existsSync(DATA_PATH)) return null;
  const saved = JSON.parse(readFileSync(DATA_PATH, 'utf-8')) as { week: string; data: Weekly };
  return saved.week === week ? saved.data : null;
}

export function saveWeekly(week: string, data: Weekly): void {
  writeFileSync(DATA_PATH, `${JSON.stringify({ week, data }, null, 2)}\n`);
}

export function getPosted(week: string): Posted | undefined {
  return load()[week];
}

export function markPosted(week: string, posted: Posted): void {
  writeFileSync(PATH, `${JSON.stringify({ ...load(), [week]: posted }, null, 2)}\n`);
}
