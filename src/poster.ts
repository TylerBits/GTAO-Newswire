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
    // Log the full payload on failure so we can diagnose the bad field
    console.error('  Failed payload:', payload.slice(0, 3000));
    throw new Error(`Discord webhook ${response.status}: ${body}`);
  }
}

export async function postAllArticles(
  webhookUrl: string,
  articleEmbeds: Array<{ title: string; embeds: DiscordEmbed[] }>,
): Promise<void> {
  for (let i = 0; i < articleEmbeds.length; i++) {
    if (i > 0) await sleep(RATE_LIMIT_MS);
    const { title, embeds } = articleEmbeds[i];
    await postToWebhook(webhookUrl, embeds);
    console.log(`  Posted: ${title}`);
  }
}
