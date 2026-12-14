const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The latest weekly reset (Thursday 10:00 UTC) at or before `now`. */
export function weekStart(now: Date): Date {
  const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 10));
  reset.setUTCDate(reset.getUTCDate() - ((reset.getUTCDay() + 3) % 7)); // back to Thursday
  if (reset > now) reset.setUTCDate(reset.getUTCDate() - 7);
  return reset;
}

/** Friday 12:00 UTC: after this we post with whatever we have. */
export function deadline(start: Date): Date {
  return new Date(start.getTime() + DAY + 2 * HOUR);
}
