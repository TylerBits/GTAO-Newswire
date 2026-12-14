// One entry per GTA Online week: which messages were posted and whether it has the full list.
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

const PATH = join(process.cwd(), 'data', 'posted-weeks.json');

export interface Posted {
  messageIds: string[];
  complete: boolean;
}

// A corrupt file throws on purpose: treating it as empty would repost.
function load(): Record<string, Posted> {
  return existsSync(PATH) ? (JSON.parse(readFileSync(PATH, 'utf-8')) as Record<string, Posted>) : {};
}

export function getPosted(week: string): Posted | undefined {
  return load()[week];
}

export function markPosted(week: string, posted: Posted): void {
  writeFileSync(PATH, `${JSON.stringify({ ...load(), [week]: posted }, null, 2)}\n`);
}
