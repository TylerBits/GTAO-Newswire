import type { Container } from './format';

function webhook(base: string, path: string): string {
  const url = new URL(base);
  url.pathname += path;
  url.searchParams.set('wait', 'true');
  url.searchParams.set('with_components', 'true');
  return url.toString();
}

async function send(method: string, url: string, body: unknown): Promise<{ id: string }> {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  // Never log the URL: it contains the webhook token.
  if (!res.ok) throw new Error(`Discord webhook ${res.status}: ${(await res.text()).slice(0, 500)}`);
  return (await res.json()) as { id: string };
}

/** Posts a new message, or edits `messageId`. Returns the message id. */
export async function postMessage(base: string, components: Container[], messageId?: string): Promise<string> {
  const body = { flags: 32768, components, allowed_mentions: { parse: [] } };
  const res = messageId
    ? await send('PATCH', webhook(base, `/messages/${messageId}`), body)
    : await send('POST', webhook(base, ''), body);
  return res.id;
}

/** Plain-text warning to the private alert channel. Never breaks the run. */
export async function alert(message: string): Promise<void> {
  console.warn(`ALERT: ${message}`);
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  await send('POST', webhook(url, ''), { content: `⚠️ GTAO bot: ${message}`.slice(0, 1900), allowed_mentions: { parse: [] } }).catch(
    (err: Error) => console.warn(`Alert failed: ${err.message}`),
  );
}
