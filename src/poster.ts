import type { DiscordEmbed } from './formatter';

const RATE_LIMIT_MS = 1500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function postToWebhook(webhookUrl: string, embeds: DiscordEmbed[]): Promise<void> {
  const payload = JSON.stringify({ embeds });
  console.log('  Sending embed payload (first 500 chars):', payload.slice(0, 500));

  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  });

  if (!response.ok) {
    const body = await response.text();
    console.error('  Full payload that failed:', payload.slice(0, 2000));
    throw new Error(`Discord webhook ${response.status}: ${body}`);
  }
}

export async function postArticle(webhookUrl: string, embeds: DiscordEmbed[], title: string): Promise<void> {
  // Discord allows up to 10 embeds per message; chunk if needed
  const chunks: DiscordEmbed[][] = [];
  for (let i = 0; i < embeds.length; i += 10) {
    chunks.push(embeds.slice(i, i + 10));
  }

  for (let i = 0; i < chunks.length; i++) {
    if (i > 0) await sleep(RATE_LIMIT_MS);
    await postToWebhook(webhookUrl, chunks[i]);
  }

  console.log(`  Posted: ${title}`);
}

export async function postAllArticles(
  webhookUrl: string,
  articleEmbeds: Array<{ title: string; embeds: DiscordEmbed[] }>,
): Promise<void> {
  for (let i = 0; i < articleEmbeds.length; i++) {
    if (i > 0) await sleep(RATE_LIMIT_MS);
    await postArticle(webhookUrl, articleEmbeds[i].embeds, articleEmbeds[i].title);
  }
}
