import 'dotenv/config';
import { fetchNewswireArticles } from './fetcher';
import { filterGTAOnline } from './filter';
import { filterNew, markPosted } from './tracker';
import { formatEmbed } from './formatter';
import { postEmbeds } from './poster';

async function main(): Promise<void> {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
  if (!webhookUrl) {
    throw new Error('DISCORD_WEBHOOK_URL is not set');
  }

  console.log('Fetching Rockstar Newswire...');
  const all = await fetchNewswireArticles();
  console.log(`Total articles fetched: ${all.length}`);

  const gtaArticles = filterGTAOnline(all);
  console.log(`GTA Online articles: ${gtaArticles.length}`);

  const newArticles = filterNew(gtaArticles);
  console.log(`New (not yet posted): ${newArticles.length}`);

  if (newArticles.length === 0) {
    console.log('Nothing new to post. Done.');
    return;
  }

  const embeds = newArticles.map(formatEmbed);
  console.log(`Posting ${embeds.length} embed(s) to Discord...`);
  await postEmbeds(webhookUrl, embeds);

  markPosted(newArticles.map((a) => a.url));
  console.log('Done.');
}

main().catch((err: unknown) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
