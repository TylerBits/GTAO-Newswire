import 'dotenv/config';
import { fetchNewswireArticles, enrichArticles } from './fetcher';
import { filterGTAOnline, filterRecent } from './filter';
import { filterNew, markPosted } from './tracker';
import { formatArticleContainers } from './formatter';
import { postAllArticles } from './poster';

async function main(): Promise<void> {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
  if (!webhookUrl) throw new Error('DISCORD_WEBHOOK_URL is not set');

  console.log('Fetching Rockstar Newswire listing...');
  const all = await fetchNewswireArticles();
  console.log(`Total articles: ${all.length}`);

  const gtaOnly = filterGTAOnline(all);
  console.log(`GTA Online articles: ${gtaOnly.length}`);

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

  const articleData = enriched.map((a) => ({
    title: a.title,
    containers: formatArticleContainers(a),
  }));

  console.log(`Posting ${newArticles.length} article(s)...`);
  await postAllArticles(webhookUrl, articleData);

  markPosted(enriched.map((a) => a.url));
  console.log('Done.');
}

main().catch((err: unknown) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
