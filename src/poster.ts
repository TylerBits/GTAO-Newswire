import type { DiscordMessagePayload } from './formatter';

function webhook(base: string, path: string): string {
  const url = new URL(base);
  url.pathname += path;
  url.searchParams.set('wait', 'true');
  url.searchParams.set('with_components', 'true');
  return url.toString();
}

async function send(method: string, url: string, body: unknown, files: DiscordMessagePayload['attachments'] = []): Promise<{ id: string }> {
  for (let attempt = 1; ; attempt++) {
    let init: RequestInit = { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    if (files.length) {
      const form = new FormData();
      form.append('payload_json', JSON.stringify(body));
      files.forEach((f, i) => form.append(`files[${i}]`, new Blob([new Uint8Array(f.buffer)], { type: f.contentType }), f.filename));
      init = { method, body: form };
    }
    const res = await fetch(url, init);
    if (res.status === 429 && attempt < 4) {
      const { retry_after = 2 } = (await res.json().catch(() => ({}))) as { retry_after?: number };
      await new Promise((r) => setTimeout(r, retry_after * 1000 + 250));
      continue;
    }
    // Never log the URL: it contains the webhook token.
    if (!res.ok) throw new Error(`Discord webhook ${res.status}: ${(await res.text()).slice(0, 500)}`);
    return res.status === 204 ? { id: '' } : ((await res.json()) as { id: string });
  }
}

/** Posts a new message, or edits `messageId`. Returns the message id. */
export async function postMessage(base: string, message: DiscordMessagePayload, messageId?: string): Promise<string> {
  const { flags, components, allowed_mentions, attachments } = message;
  // `attachments` also drops the previous files when a message is edited.
  const body = { flags, components, allowed_mentions, attachments: attachments.map((a, id) => ({ id, filename: a.filename })) };
  const res = messageId
    ? await send('PATCH', webhook(base, `/messages/${messageId}`), body, attachments)
    : await send('POST', webhook(base, ''), body, attachments);
  return res.id;
}

export async function deleteMessage(base: string, messageId: string): Promise<void> {
  await send('DELETE', webhook(base, `/messages/${messageId}`), undefined);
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
