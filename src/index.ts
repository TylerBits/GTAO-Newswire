import 'dotenv/config';
import { enrichArticles, fetchNewswireArticles, type Article } from './fetcher';
import { filterGTAOnline, filterRecent } from './filter';
import { mkdirSync, writeFileSync } from 'fs';
import { toDesignData } from './adapter';
import { formatArticleMessages, type DiscordMessagePayload } from './formatter';
import { buildItemLinkCache } from './items';
import { alert, deleteMessage, postMessage } from './poster';
import { buildVehicleLinkCache, setSourcePrices } from './prices';
import { fetchWeekly, fetchWikiSalvage, SOURCES, type Weekly } from './sources';
import { getPosted, markPosted, savedWeekly, saveWeekly } from './tracker';
import { deadline, weekStart } from './week';

const flag = (name: string): boolean => process.env[name] === 'true';

/** This week's Rockstar article with its banner. Prefers the weekly one over the GTA+ one. */
async function findArticle(start: Date): Promise<Article | null> {
  const dayStart = new Date(start).setUTCHours(0, 0, 0, 0);
  const week = filterRecent(filterGTAOnline(await fetchNewswireArticles()), 7).filter(
    (a) => Date.parse(a.publishedAt) >= dayStart,
  );
  const article = week.find((a) => !/GTA\s*\+/i.test(a.title)) ?? week[0];
  return article ? (await enrichArticles([article]))[0] : null;
}

async function buildMessages(start: Date, article: Article | null, data: Weekly | null): Promise<DiscordMessagePayload[]> {
  // Without an article the header still needs a title and a link.
  const base: Article = article ?? {
    title: 'GTA Online Weekly Update',
    url: 'https://www.rockstargames.com/newswire',
    excerpt: '',
    imageUrl: null,
    publishedAt: start.toISOString(),
    tags: [],
  };
  if (!data) {
    const note = `# [${base.title}](${base.url})\nThe full list is not available yet. This message will update when it is.`;
    return [{ flags: 32768, components: [{ type: 10, content: note }], allowed_mentions: { parse: [] }, attachments: [] }];
  }
  await buildVehicleLinkCache();
  await buildItemLinkCache();
  setSourcePrices(data.prices ?? {});
  // Dates come from the GTA week, not from when the article went up.
  return formatArticleMessages({ ...base, publishedAt: start.toISOString() }, toDesignData(data));
}

async function main(): Promise<void> {
  const dryRun = flag('DRY_RUN');
  const test = flag('TEST_CHANNEL');
  const force = flag('FORCE_POST') || test || dryRun;

  const webhookUrl = test ? process.env.ALERT_WEBHOOK_URL : process.env.DISCORD_WEBHOOK_URL;
  if (!webhookUrl && !dryRun) throw new Error(`${test ? 'ALERT' : 'DISCORD'}_WEBHOOK_URL is not set`);

  const now = new Date();
  const start = weekStart(now);
  const week = start.toISOString().slice(0, 10);
  const posted = getPosted(week);
  if (posted?.complete && !force) {
    console.log(`Week ${week} already posted. Done.`);
    return;
  }

  const late = now >= deadline(start);
  const problems: string[] = [];

  const article = await findArticle(start).catch((err: Error) => {
    problems.push(`Rockstar Newswire: ${err.message.split('\n')[0]}`);
    return null;
  });
  console.log(`Rockstar article: ${article?.title ?? 'none'}`);

  if (dryRun) {
    // Report every source, not just the first that works.
    for (const source of SOURCES) {
      const { data } = await fetchWeekly(start, [source]);
      console.log(`Source ${source.name}: ${data ? `${data.bonuses.length} bonuses, ${data.discounts.length} discounts` : 'FAILED'}`);
    }
  }

  const result = await fetchWeekly(start);
  if (result.data) saveWeekly(week, result.data);
  const data = result.data ?? savedWeekly(week);
  problems.push(...result.problems);

  let hasValues = false;
  if (data) {
    const wiki = await fetchWikiSalvage(start).catch(() => null);
    if (wiki) {
      const flagged = new Set(data.salvage?.filter((s) => s.claimable).map((s) => s.name));
      data.salvage = wiki.map((row) => ({ ...row, claimable: row.claimable || flagged.has(row.name) }));
      hasValues = true;
    } else {
      problems.push('gta.wiki: salvage values for this week not listed yet');
    }
  }
  problems.forEach((p) => console.warn(p));

  if (!force && !late && (!article || !data || !hasValues)) {
    console.log('Waiting for the Rockstar article and weekly data. Next run will retry.');
    return;
  }
  if (!article && !data) throw new Error(`Nothing to post for week ${week}. ${problems.join('; ')}`);

  const messages = await buildMessages(start, article, data);

  if (dryRun) {
    // The cards are images, so write them out to be looked at.
    mkdirSync('dry-run', { recursive: true });
    for (const m of messages) for (const f of m.attachments) writeFileSync(`dry-run/${f.filename}`, f.buffer);
    console.log(JSON.stringify(messages.map((m) => m.components), null, 2));
    return;
  }

  // An incomplete post that is still incomplete needs no edit.
  if (!data && posted && !test) {
    await alert(`Week ${week} still has no weekly list. ${problems.join('; ')}`);
    return;
  }

  // Messages already sent for this week are edited, the rest are new. Saved after each one.
  const ids = test ? [] : [...(posted?.messageIds ?? [])];
  for (const [i, message] of messages.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1500)); // Discord rate limit
    ids[i] = await postMessage(webhookUrl!, message, ids[i]);
    if (!test) markPosted(week, { messageIds: ids, complete: hasValues && i === messages.length - 1 });
  }
  // A re-post that needs fewer messages removes the leftovers.
  if (ids.length > messages.length) {
    for (const id of ids.splice(messages.length)) await deleteMessage(webhookUrl!, id);
    markPosted(week, { messageIds: ids, complete: hasValues });
  }
  console.log(`Sent week ${week} (${messages.length} message(s)) from ${data?.source ?? 'Rockstar only'}.`);
  if (problems.length) await alert(problems.join('; '));
}

main().catch(async (err: Error) => {
  console.error('Fatal error:', err);
  if (!flag('DRY_RUN')) await alert(err.message);
  process.exit(1);
});
