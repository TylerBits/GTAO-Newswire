import { type ContainerComponent, COMPONENTS_V2_FLAG } from './formatter';

const RATE_LIMIT_MS = 1500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function postToWebhook(webhookUrl: string, containers: ContainerComponent[]): Promise<void> {
  const payload = JSON.stringify({ flags: COMPONENTS_V2_FLAG, components: containers });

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
  articleData: Array<{ title: string; containers: ContainerComponent[] }>,
): Promise<void> {
  let postCount = 0;

  for (const { title, containers } of articleData) {
    if (postCount > 0) await sleep(RATE_LIMIT_MS);
    await postToWebhook(webhookUrl, containers);
    postCount++;
    console.log(`  Posted: ${title}`);
  }
}
