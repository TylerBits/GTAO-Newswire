export interface Env {
  DISCORD_PUBLIC_KEY: string;
  GITHUB_TOKEN: string;
  GITHUB_OWNER: string;
  GITHUB_REPO: string;
  GITHUB_WORKFLOW?: string;
  GITHUB_REF?: string;
}

interface DiscordInteraction {
  type: number;
  member?: { permissions?: string };
  data?: {
    name: string;
    options?: Array<{ name: string; value: string | number | boolean }>;
  };
}

function hexToUint8Array(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function verifyDiscordSignature(
  request: Request,
  rawBody: string,
  publicKeyHex: string,
): Promise<boolean> {
  const signature = request.headers.get('X-Signature-Ed25519');
  const timestamp = request.headers.get('X-Signature-Timestamp');
  if (!signature || !timestamp || !publicKeyHex) return false;

  try {
    const key = await crypto.subtle.importKey(
      'raw',
      hexToUint8Array(publicKeyHex),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    const message = new TextEncoder().encode(timestamp + rawBody);
    return await crypto.subtle.verify('Ed25519', key, hexToUint8Array(signature), message);
  } catch {
    return false;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function replyMessage(content: string, ephemeral = false): Response {
  return jsonResponse({
    type: 4, // CHANNEL_MESSAGE_WITH_SOURCE
    data: {
      content,
      ...(ephemeral ? { flags: 64 } : {}),
    },
  });
}

async function triggerWorkflow(env: Env, force: boolean): Promise<{ ok: boolean; detail: string }> {
  const workflow = env.GITHUB_WORKFLOW || 'weekly-news.yml';
  const ref = env.GITHUB_REF || 'main';
  const url = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/actions/workflows/${workflow}/dispatches`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'gtao-weekly-bot-worker',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      ref,
      inputs: { force: force ? 'true' : 'false' },
    }),
  });

  if (res.status === 204) {
    return {
      ok: true,
      detail: `https://github.com/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/actions/workflows/${workflow}`,
    };
  }

  const errText = await res.text();
  return { ok: false, detail: `GitHub API ${res.status}: ${errText.slice(0, 300)}` };
}

async function getLatestRunStatus(env: Env): Promise<string> {
  const workflow = env.GITHUB_WORKFLOW || 'weekly-news.yml';
  const url = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/actions/workflows/${workflow}/runs?per_page=1`;

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'gtao-weekly-bot-worker',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });

  if (!res.ok) {
    return `Could not check workflow status (GitHub API ${res.status}).`;
  }

  const data = (await res.json()) as {
    workflow_runs?: Array<{
      status: string;
      conclusion: string | null;
      created_at: string;
      html_url: string;
    }>;
  };
  const run = data.workflow_runs?.[0];
  if (!run) return 'No workflow runs found yet.';

  const state = run.conclusion ? `${run.status} (${run.conclusion})` : run.status;
  return `**Latest GTAO Weekly Bot Run**\n- **Status:** ${state}\n- **Started:** ${run.created_at}\n- **Logs:** ${run.html_url}`;
}

export default {
  // Backup scheduler, independent of GitHub's. The bot ignores runs once the week is posted.
  async scheduled(_event: unknown, env: Env): Promise<void> {
    // GitHub disables schedules after 60 idle days; re-enabling is harmless otherwise.
    const workflow = env.GITHUB_WORKFLOW || 'weekly-news.yml';
    await fetch(`https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/actions/workflows/${workflow}/enable`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'gtao-weekly-bot-worker',
      },
    });
    const result = await triggerWorkflow(env, false);
    if (!result.ok) throw new Error(result.detail);
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'GET') {
      return new Response('GTAO Weekly Bot Interactions Worker is running.', { status: 200 });
    }
    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    const rawBody = await request.text();
    const isValid = await verifyDiscordSignature(request, rawBody, env.DISCORD_PUBLIC_KEY);
    if (!isValid) {
      return new Response('Invalid request signature', { status: 401 });
    }

    const interaction = JSON.parse(rawBody) as DiscordInteraction;

    // Discord endpoint verification PING
    if (interaction.type === 1) {
      return jsonResponse({ type: 1 });
    }

    // Slash commands
    if (interaction.type === 2 && interaction.data) {
      const { name, options } = interaction.data;

      if (name === 'weekly' || name === 'test') {
        // Posting is limited to members with Manage Server (0x20). No member means a DM: refused.
        if (!(BigInt(interaction.member?.permissions ?? '0') & BigInt(0x20))) {
          return replyMessage('You need the Manage Server permission to use this.', true);
        }
        const forceOpt = options?.find((o) => o.name === 'force')?.value === true;
        const force = name === 'test' ? true : forceOpt;
        const result = await triggerWorkflow(env, force);
        if (!result.ok) {
          return replyMessage(`Failed to trigger workflow.\n\`${result.detail}\``, true);
        }
        return replyMessage(
          `Triggered **GTAO Weekly Bot** (${force ? 'force test mode' : 'normal mode'}). The update will post shortly.\nTrack progress: ${result.detail}`,
        );
      }

      if (name === 'status') {
        const statusMsg = await getLatestRunStatus(env);
        return replyMessage(statusMsg, true);
      }

      return replyMessage(`Unknown command: \`/${name}\``, true);
    }

    return jsonResponse({ error: 'Unsupported interaction type' }, 400);
  },
};
