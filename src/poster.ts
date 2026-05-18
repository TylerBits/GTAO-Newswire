import type { DiscordEmbed } from './formatter';

const RATE_LIMIT_MS = 1500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function postToWebhook(webhookUrl: string, embeds: DiscordEmbed[]): Promise<void> {
  const payload = JSON.stringify({ embeds });

  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  });

  if (!response.ok) {
    const body = await response.text();
    console.error('  Failed payload:', payload.slice(0, 3000));
    throw new Error(`Discord webhook ${response.status}: ${body}`);
  }
}

export async function postAllArticles(
  webhookUrl: string,
  articleMessages: Array<{ title: string; messages: DiscordEmbed[][] }>,
): Promise<void> {
  let postCount = 0;

  for (const { title, messages } of articleMessages) {
    for (let m = 0; m < messages.length; m++) {
      if (postCount > 0) await sleep(RATE_LIMIT_MS);
      await postToWebhook(webhookUrl, messages[m]);
      postCount++;
    }
    console.log(`  Posted: ${title} (${messages.length} message${messages.length > 1 ? 's' : ''})`);
  }
}
