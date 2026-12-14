import 'dotenv/config';

const APP_ID = process.env.DISCORD_APPLICATION_ID;
const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;
const GUILD_ID = process.env.DISCORD_GUILD_ID; // Optional: set for instant guild registration

const COMMANDS = [
  {
    name: 'weekly',
    default_member_permissions: '32', // Manage Server
    description: 'Fetch and post the latest GTA Online weekly update',
    options: [
      {
        name: 'force',
        description: 'Re-post the latest GTA Online update even if already posted',
        type: 5, // BOOLEAN
        required: false,
      },
    ],
  },
  {
    name: 'test',
    default_member_permissions: '32', // Manage Server
    description: 'Force-post the latest GTA Online update to test the bot',
  },
  {
    name: 'status',
    description: 'Check the latest GTAO Weekly Bot GitHub Actions run status',
  },
];

async function register(): Promise<void> {
  if (!APP_ID) throw new Error('DISCORD_APPLICATION_ID is not set');
  if (!BOT_TOKEN) throw new Error('DISCORD_BOT_TOKEN is not set');

  const url = GUILD_ID
    ? `https://discord.com/api/v10/applications/${APP_ID}/guilds/${GUILD_ID}/commands`
    : `https://discord.com/api/v10/applications/${APP_ID}/commands`;

  console.log(`Registering ${COMMANDS.length} slash command(s) (${GUILD_ID ? `guild ${GUILD_ID}` : 'global'})...`);

  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bot ${BOT_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(COMMANDS),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Discord API ${res.status}: ${text}`);
  }

  const registered = JSON.parse(text) as Array<{ name: string; id: string }>;
  for (const cmd of registered) {
    console.log(`  /${cmd.name} (id: ${cmd.id})`);
  }
  console.log('Done.');
}

register().catch((err: unknown) => {
  console.error('Failed to register commands:', err);
  process.exit(1);
});
