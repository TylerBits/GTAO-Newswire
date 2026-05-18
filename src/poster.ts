import type { DiscordEmbed } from './formatter';

const RATE_LIMIT_MS = 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function postEmbed(webhookUrl: string, embed: DiscordEmbed): Promise<void> {
  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ embeds: [embed] }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Discord webhook ${response.status}: ${body}`);
  }
}

export async function postEmbeds(webhookUrl: string, embeds: DiscordEmbed[]): Promise<void> {
  for (let i = 0; i < embeds.length; i++) {
    if (i > 0) await sleep(RATE_LIMIT_MS);
    await postEmbed(webhookUrl, embeds[i]);
    console.log(`  Posted: ${embeds[i].title}`);
  }
}
