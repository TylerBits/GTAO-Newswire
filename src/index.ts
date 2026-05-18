import 'dotenv/config';
import { fetchNewswireArticles, enrichArticles } from './fetcher';
import { filterGTAOnline, filterRecent } from './filter';
import { filterNew, markPosted } from './tracker';
import { formatArticleEmbeds } from './formatter';
import { postAllArticles } from './poster';

async function main(): Promise<void> {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
  if (!webhookUrl) throw new Error('DISCORD_WEBHOOK_URL is not set');

  console.log('Fetching Rockstar Newswire listing...');
  const all = await fetchNewswireArticles();
  console.log(`Total articles: ${all.length}`);

  const gtaOnly = filterGTAOnline(all);
  console.log(`GTA Online articles: ${gtaOnly.length}`);

  // Only post articles published in the last 7 days
  const recent = filterRecent(gtaOnly, 7);
  console.log(`Recent (past 7 days): ${recent.length}`);

  const newArticles = filterNew(recent);
  console.log(`New (not yet posted): ${newArticles.length}`);

  if (newArticles.length === 0) {
    console.log('Nothing new to post. Done.');
    return;
  }

  console.log('Fetching full article content...');
  const enriched = await enrichArticles(newArticles);

  const articleEmbeds = enriched.map((a) => ({
    title: a.title,
    embeds: formatArticleEmbeds(a),
  }));

  const totalEmbeds = articleEmbeds.reduce((sum, a) => sum + a.embeds.length, 0);
  console.log(`Posting ${newArticles.length} article(s) (${totalEmbeds} embeds) to Discord...`);
  await postAllArticles(webhookUrl, articleEmbeds);

  markPosted(enriched.map((a) => a.url));
  console.log('Done.');
}

main().catch((err: unknown) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
