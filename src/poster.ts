import type { Container } from './formatter';

const RATE_LIMIT_MS = 1500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function postComponents(webhookUrl: string, components: Container[]): Promise<void> {
  const url = (webhookUrl.includes('?') ? `${webhookUrl}&` : `${webhookUrl}?`) + 'wait=true&with_components=true';
  const maskedUrl = url.replace(/\/([^/?]+)(\?.*)?$/, '/***$2');
  console.log(`  POST ${maskedUrl} (${components.length} container(s))`);

  const payload = JSON.stringify({ flags: 32768, components });

  const response = await fetch(url, {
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
  articleMessages: Array<{ title: string; messages: Container[][] }>,
): Promise<void> {
  let postCount = 0;

  for (const { title, messages } of articleMessages) {
    for (let m = 0; m < messages.length; m++) {
      if (messages[m].length === 0) continue;
      if (postCount > 0) await sleep(RATE_LIMIT_MS);
      await postComponents(webhookUrl, messages[m]);
      postCount++;
    }
    console.log(`  Posted: ${title} (${messages.length} message${messages.length > 1 ? 's' : ''})`);
  }
}
