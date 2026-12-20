const { EmbedBuilder, Events } = require('discord.js');
const config = require('./config');

const ALERT_THROTTLE_MS = 30 * 60_000;
const AI_PROBE_MS = 15 * 60_000;
// The endpoint must give the same verdict this many times in a row before any alert is sent,
// so a single timeout (or a single lucky reply) does not page the webhook.
const AI_CONFIRM_TRIES = 3;
const AI_CONFIRM_DELAY_MS = 30_000;
const HEARTBEAT_MS = 5 * 60_000;
// The gateway is checked every minute and must stay down for both the grace period and
// GATEWAY_CONFIRM_TRIES checks in a row, so a Discord hiccup or a deploy never pages the owner.
const GATEWAY_CHECK_MS = 60_000;
const GATEWAY_GRACE_MS = 5 * 60_000;
const GATEWAY_CONFIRM_TRIES = 3;

const lastAlert = new Map();
let clientRef = null;

function alertEmbed(title, description) {
  return new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle(`⚠️ ${title}`)
    .setDescription(String(description || '').slice(0, 3900))
    .setFooter({ text: 'ScoutBot health alert' })
    .setTimestamp();
}

// Optional external webhook: works even before Discord login, which is the only channel that
// can report a failed login. Configure ALERT_WEBHOOK_URL with a Discord webhook URL.
async function postWebhook(title, description) {
  if (!config.alertWebhookUrl) return false;
  try {
    const response = await fetch(config.alertWebhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: `⚠️ **${title}**\n${String(description || '').slice(0, 1800)}`,
        allowed_mentions: { parse: [] },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    return response.ok;
  } catch (err) {
    console.error('[health] webhook alert failed:', err.message);
    return false;
  }
}

// Sends one alert to the bot owner (DM) and/or the external webhook. Identical alerts are
// throttled so a repeated failure cannot flood the owner; pass force to bypass the throttle.
async function alertOwner(title, description, { key = title, force = false } = {}) {
  const now = Date.now();
  if (!force && now - (lastAlert.get(key) || 0) < ALERT_THROTTLE_MS) return false;
  lastAlert.set(key, now);

  const body = String(description || '').slice(0, 1900);
  let delivered = await postWebhook(title, body);

  const client = clientRef;
  if (client?.isReady?.()) {
    const owner = await client.users.fetch(config.owner.id).catch(() => null);
    if (owner) {
      const sent = await owner.send({ embeds: [alertEmbed(title, body)] })
        .then(() => true)
        .catch(() => false);
      delivered = delivered || sent;
    }
  }

  if (!delivered) console.error('[health] owner alert not delivered:', title);
  return delivered;
}

// GET /models is a cheap reachability check: any HTTP answer except 401/403 means the endpoint
// answers (a 404 is fine, not every provider exposes /models).
async function probeAi() {
  if (!config.ai.apiKey) return { ok: false, reason: 'AI_API_KEY is missing from the .env file.' };
  try {
    const response = await fetch(`${config.ai.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${config.ai.apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401 || response.status === 403) {
      return { ok: false, auth: true, reason: `The AI API rejected the key (HTTP ${response.status}).` };
    }
    return { ok: true, status: response.status };
  } catch (err) {
    return { ok: false, reason: `The AI endpoint is unreachable: ${err.message}` };
  }
}

function register(client) {
  clientRef = client;

  let recoveryPending = false;
  let gatewayDownSince = null;
  let gatewayMisses = 0;
  let gatewayAlerted = false;

  // Repeats the probe until it gets `expectedOk` AI_CONFIRM_TRIES times in a row.
  // Returns the last result when confirmed, or null as soon as the outcome differs.
  const confirmAi = async (expectedOk) => {
    let last = null;
    for (let i = 0; i < AI_CONFIRM_TRIES; i++) {
      last = await probeAi();
      if (last.ok !== expectedOk) return null;
      if (i < AI_CONFIRM_TRIES - 1) await new Promise((resolve) => setTimeout(resolve, AI_CONFIRM_DELAY_MS));
    }
    return last;
  };

  const checkAi = async () => {
    if (!client.isReady()) return;
    // When the status board watches the endpoint, it repaints the dot instead of posting alerts.
    if (require('./statusboard').coversAiEndpoint()) return;
    const probe = await probeAi();
    if (probe.ok) {
      if (!recoveryPending) return;
      const confirmed = await confirmAi(true);
      if (!confirmed) return;
      recoveryPending = false;
      await alertOwner(
        'AI endpoint recovered',
        `The AI API answers again (${config.ai.baseUrl}). Confirmed by ${AI_CONFIRM_TRIES} successful checks in a row.`,
        { key: 'ai' },
      );
      return;
    }

    const confirmed = await confirmAi(false);
    if (!confirmed) return;
    recoveryPending = true;
    const span = Math.round(((AI_CONFIRM_TRIES - 1) * AI_CONFIRM_DELAY_MS) / 1000);
    await alertOwner(
      confirmed.auth ? 'AI authentication failed' : 'AI endpoint unreachable',
      `${confirmed.reason}\n\nFailed ${AI_CONFIRM_TRIES} checks in a row over ${span}s.\n\nEndpoint: ${config.ai.baseUrl}`,
      { key: 'ai' },
    );
  };

  const checkGateway = async () => {
    if (client.isReady()) {
      gatewayDownSince = null;
      gatewayMisses = 0;
      gatewayAlerted = false;
      return;
    }
    const now = Date.now();
    if (!gatewayDownSince) gatewayDownSince = now;
    gatewayMisses += 1;
    if (gatewayMisses < GATEWAY_CONFIRM_TRIES) return;
    if (now - gatewayDownSince < GATEWAY_GRACE_MS) return;
    if (gatewayAlerted) return; // one alert per outage, not one per check
    gatewayAlerted = true;
    await alertOwner(
      'Bot gateway is not ready',
      `The Discord connection has been down for over ${Math.round(GATEWAY_GRACE_MS / 60_000)} minutes (${gatewayMisses} checks in a row).`,
      { key: 'gateway' },
    );
  };

  client.once(Events.ClientReady, () => {
    setTimeout(() => checkAi().catch(() => {}), 20_000);
  });

  setInterval(() => {
    checkAi().catch(() => {});
  }, AI_PROBE_MS);
  setInterval(() => {
    checkGateway().catch(() => {});
  }, GATEWAY_CHECK_MS);

  if (config.healthcheckUrl) {
    const beat = () => fetch(config.healthcheckUrl, { signal: AbortSignal.timeout(10_000) }).catch(() => {});
    client.once(Events.ClientReady, beat);
    setInterval(beat, HEARTBEAT_MS);
  }
}

module.exports = {
  register,
  alertOwner,
  probeAi,
  status: () => ({
    lastAlerts: [...lastAlert.entries()].map(([key, at]) => ({ key, at })).sort((a, b) => b.at - a.at),
    tracked: lastAlert.size,
  }),
  notify: (title, description, options) => alertOwner(title, description, options),
};
