import { IS_COMPONENTS_V2_FLAG, type DiscordMessagePayload } from './formatter';

const RATE_LIMIT_MS = 1500;
const MAX_RETRIES = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function buildWebhookEndpoint(webhookUrl: string): string {
  const parsed = new URL(webhookUrl);
  parsed.searchParams.set('wait', 'true');
  // Required for Discord Webhooks so Components V2 & Link Buttons are accepted
  parsed.searchParams.set('with_components', 'true');
  return parsed.toString();
}

export function buildV2PayloadObject(message: DiscordMessagePayload): Record<string, unknown> {
  // STRICT Components V2 rule: omit legacy `content` and `embeds` completely!
  const payloadObj: Record<string, unknown> = {
    flags: message.flags ?? IS_COMPONENTS_V2_FLAG,
    components: message.components,
    allowed_mentions: message.allowed_mentions,
  };

  if (message.attachments.length > 0) {
    // Omit `description` / alt-text so Discord never draws a black bottom-left ALT pill over card prices
    payloadObj.attachments = message.attachments.map((att, idx) => ({
      id: idx,
      filename: att.filename,
    }));
  }

  return payloadObj;
}

async function sendDiscordMessage(
  webhookUrl: string,
  message: DiscordMessagePayload,
): Promise<void> {
  const url = buildWebhookEndpoint(webhookUrl);
  const maskedUrl = url.replace(/\/([^/?]+)(\?.*)?$/, '/***$2');
  const totalBytes = message.attachments.reduce((s, a) => s + a.buffer.length, 0);

  console.log(
    `  POST ${maskedUrl} (V2: ${message.components.length} top-level, ${message.attachments.length} file(s), ${(totalBytes / 1024).toFixed(1)} KB)`,
  );

  const payloadJson = JSON.stringify(buildV2PayloadObject(message));

  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
    let response: Response;

    if (message.attachments.length > 0) {
      const form = new FormData();
      form.append('payload_json', payloadJson);
      message.attachments.forEach((att, idx) => {
        const blob = new Blob([new Uint8Array(att.buffer)], { type: att.contentType });
        form.append(`files[${idx}]`, blob, att.filename);
      });
      response = await fetch(url, { method: 'POST', body: form });
    } else {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadJson,
      });
    }

    if (response.ok) return;

    const bodyText = await response.text();

    if (response.status === 429 && attempt <= MAX_RETRIES) {
      let retryAfterSec = 2;
      try {
        const parsed = JSON.parse(bodyText) as { retry_after?: number };
        if (typeof parsed.retry_after === 'number' && parsed.retry_after > 0) {
          retryAfterSec = parsed.retry_after;
        }
      } catch {
        const headerVal = parseFloat(response.headers.get('retry-after') ?? '');
        if (!Number.isNaN(headerVal) && headerVal > 0) retryAfterSec = headerVal;
      }
      const waitMs = Math.ceil(retryAfterSec * 1000) + 250;
      console.warn(`  [poster] HTTP 429 rate-limited — waiting ${waitMs}ms (attempt ${attempt}/${MAX_RETRIES})`);
      await sleep(waitMs);
      continue;
    }

    if (response.status >= 500 && response.status < 600 && attempt <= 2) {
      console.warn(`  [poster] HTTP ${response.status} — retrying in 2000ms (attempt ${attempt}/2)`);
      await sleep(2000);
      continue;
    }

    console.error('  Failed payload_json:', payloadJson.slice(0, 3000));
    throw new Error(`Discord webhook ${response.status}: ${bodyText}`);
  }
}

export async function postAllArticles(
  webhookUrl: string,
  articleMessages: Array<{
    title: string;
    url?: string;
    messages: DiscordMessagePayload[];
  }>,
  onArticlePosted?: (url: string) => void,
): Promise<void> {
  let postCount = 0;

  for (const { title, url, messages } of articleMessages) {
    for (let m = 0; m < messages.length; m++) {
      const msg = messages[m];
      if (msg.components.length === 0 && msg.attachments.length === 0) continue;
      if (postCount > 0) await sleep(RATE_LIMIT_MS);
      await sendDiscordMessage(webhookUrl, msg);
      postCount++;
    }
    if (url && onArticlePosted) {
      onArticlePosted(url);
    }
    console.log(
      `  Posted: ${title} (${messages.length} V2 message${messages.length > 1 ? 's' : ''})`,
    );
  }
}
