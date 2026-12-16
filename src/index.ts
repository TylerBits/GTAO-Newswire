import 'dotenv/config';
import { fetchNewswireArticles, enrichArticles } from './fetcher';
import { filterGTAOnline, filterRecent } from './filter';
import { filterNew, markPosted } from './tracker';
import { formatArticleMessages } from './formatter';
import { postAllArticles } from './poster';
import { fetchIGTAData } from './igta';
import { buildVehicleLinkCache } from './prices';
import { buildItemLinkCache } from './items';

async function main(): Promise<void> {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
  if (!webhookUrl) throw new Error('DISCORD_WEBHOOK_URL is not set');

  console.log('Building vehicle link cache...');
  await buildVehicleLinkCache();

  console.log('Building item link cache...');
  await buildItemLinkCache();

  console.log('Fetching Rockstar Newswire listing...');
  const all = await fetchNewswireArticles();
  console.log(`Total articles: ${all.length}`);

  const gtaOnly = filterGTAOnline(all);
  console.log(`GTA Online articles: ${gtaOnly.length}`);

  const recent = filterRecent(gtaOnly, 8);
  console.log(`Recent (past 8 days): ${recent.length}`);

  const forcePost = process.env.FORCE_POST === 'true';
  const newArticles = forcePost
    ? (recent.length > 0 ? recent.slice(0, 1) : gtaOnly.slice(0, 1))
    : filterNew(recent);
  console.log(
    forcePost
      ? `FORCE_POST enabled — selected ${newArticles.length} latest GTA Online article(s)`
      : `New (not yet posted): ${newArticles.length}`,
  );

  if (newArticles.length === 0) {
    console.log('Nothing new to post. Done.');
    return;
  }

  console.log('Fetching full article content...');
  const enriched = await enrichArticles(newArticles);

  const articleMessages = await Promise.all(
    enriched.map(async (a) => {
      console.log(`Fetching iGrandTheftAuto article for ${a.publishedAt}...`);
      const igta = await fetchIGTAData(a.publishedAt);
      return {
        title: a.title,
        url: a.url,
        messages: await formatArticleMessages(a, igta),
      };
    })
  );

  const totalMessages = articleMessages.reduce((sum, a) => sum + a.messages.length, 0);
  console.log(`Posting ${newArticles.length} article(s) (${totalMessages} Discord message(s))...`);
  await postAllArticles(webhookUrl, articleMessages, (postedUrl) => {
    markPosted([postedUrl]);
  });

  console.log('Done.');
}

main().catch((err: unknown) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
