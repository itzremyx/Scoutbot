const path = require('path');
const dotenv = require('dotenv');

const envPath = path.join(__dirname, '..', '.env');
dotenv.config({ path: envPath });

const envNumber = (name, fallback) => {
  const raw = process.env[name]?.trim();
  const value = Number(raw);
  return raw && Number.isFinite(value) ? value : fallback;
};

// Secrets pasted into .env often keep spaces, newlines or surrounding quotes.
const cleanSecret = (value) => (value ?? '').trim().replace(/^(['"])([\s\S]*)\1$/, '$2').trim();

// dotenv keeps the first occurrence of a key, so a stale token left above a new one keeps
// being used (and rejected) even after the new line is added.
function warnOnDuplicateEnvKeys(keys) {
  let text = '';
  try {
    text = require('fs').readFileSync(envPath, 'utf8');
  } catch {
    return;
  }
  const lines = text.split(/\r?\n/);
  for (const key of keys) {
    const pattern = new RegExp('^\\s*(?:export\\s+)?' + key + '\\s*=');
    const count = lines.filter((line) => pattern.test(line)).length;
    if (count > 1) console.warn(`Config: .env defines ${key} ${count} times; only the first line is read.`);
  }
}

warnOnDuplicateEnvKeys(['GITHUB_TOKEN']);

// Human-editable, non-secret settings live in config.json at the repo root, so channels, roles
// and models can be changed without touching .env (reserved for secrets and deploy-injected
// values). Values in config.json win; .env is used as a fallback when a key is missing.
function readFileConfig() {
  try {
    return JSON.parse(require('fs').readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`Config: could not read config.json: ${err.message}`);
    return {};
  }
}

// config.json lists support/staff roles as an array; .env uses a comma-separated string.
// .env wins when set so deploy-injected values keep working; config.json fills the gaps.
function roleList(fileValue, envName, fallback) {
  const envValue = process.env[envName];
  const source = envValue ? envValue.split(',') : (Array.isArray(fileValue) && fileValue.length ? fileValue : fallback.split(','));
  return source.map((id) => String(id).trim()).filter(Boolean);
}

function buildConfig() {
  const file = readFileConfig();
  const chatBaseUrl = (process.env.AI_BASE_URL || 'https://scoutcode.dev/v1').replace(/\/+$/, '');
  const imageBaseUrl = (process.env.AI_IMAGE_BASE_URL || chatBaseUrl).replace(/\/+$/, '');
  return {
    token: process.env.DISCORD_TOKEN,
    githubToken: cleanSecret(process.env.GITHUB_TOKEN) || undefined,
    // Repository watched for changelogs and used as the tracker for /report issues.
    githubRepo: process.env.GITHUB_REPO || 'itzremyx/Scoutbot',
    discordBotSecret: process.env.DISCORD_BOT_SECRET || '',
    siteUrl: (process.env.SCOUTCODE_SITE_URL || (process.env.AI_BASE_URL || 'https://scoutcode.dev/v1').replace(/\/v1\/?$/, '')).replace(/\/+$/, ''),
    owner: {
      name: file.owner?.name || 'Gentra',
      id: process.env.BOT_OWNER_ID || file.owner?.id || '1561860035158736898',
    },
    // The single Discord server this installation runs for. Used to register slash commands
    // and as the fallback target for DM appeals.
    mainGuildId: process.env.MAIN_GUILD_ID || file.mainGuildId || '1565465623910424586',
    // Health alerts: a Discord webhook (works even before login) and an optional external
    // heartbeat URL (e.g. healthchecks.io) pinged every 5 minutes.
    alertWebhookUrl: process.env.ALERT_WEBHOOK_URL || '',
    healthcheckUrl: process.env.HEALTHCHECK_URL || '',
    // External integration webhook: called when a ticket closes so an external workflow
    // (GitHub, Trello, Notion, Zapier...) can archive the ticket.
    ticketWebhookUrl: process.env.TICKET_WEBHOOK_URL || '',
    ticketWebhookSecret: process.env.TICKET_WEBHOOK_SECRET || '',
    // Minimal read-only status dashboard. Disabled unless a token is set.
    // DASHBOARD_PORT wins; otherwise fall back to the panel's allocated PORT (Enzonic exports
    // SERVER_PORT as PORT), so the page is reachable through the server's public allocation.
    dashboard: {
      port: envNumber('DASHBOARD_PORT', envNumber('PORT', 3000)),
      token: process.env.DASHBOARD_TOKEN || '',
    },
    defaultPersonality: 'A professional support assistant: polite, factual and helpful. You answer the question that was asked and nothing more.',
    // Pinged when the AI cannot help. Empty if SUPPORT_USER_ID is not set: the bot never pings
    // a stranger just because an operator forgot to configure their own support contact.
    // The 3 main support role IDs pinged when the assistant cannot resolve a ticket.
    supportRoleIds: roleList(file.roles?.support, 'SUPPORT_ROLE_IDS', '1568020506123173960,1568020415903834132,1568034634116243456'),
    supportUserId: process.env.SUPPORT_USER_ID || file.supportUserId || '',
    ai: {
      apiKey: process.env.AI_API_KEY,
      baseUrl: chatBaseUrl,
      model: process.env.AI_MODEL || file.ai?.model || 'minimax-m3.1-flash',
      // The fallback model must exist on AI_BASE_URL. If you switch to a different OpenAI-compatible
      // endpoint that does not serve nemotron-3.5-super-vl, set AI_MODEL_FALLBACK to a model it does serve.
      fallbackModel: process.env.AI_MODEL_FALLBACK || file.ai?.fallbackModel || 'nemotron-3.5-super-vl',
      visionModel: process.env.AI_VISION_MODEL || file.ai?.visionModel || 'auto',
      reasoningEffort: process.env.AI_REASONING_EFFORT ?? file.ai?.reasoningEffort ?? 'medium',
      maxTokens: 2048,
      timeoutMs: 180_000,
      imageModel: process.env.AI_IMAGE_MODEL || file.ai?.imageModel || 'gpt-5-mini-image',
      imageBaseUrl,
      imageEndpoint: process.env.AI_IMAGE_ENDPOINT || '/images/generations',
      imageApiKey: process.env.AI_IMAGE_API_KEY || process.env.AI_API_KEY,
      imageDailyLimit: envNumber('AI_IMAGE_DAILY_LIMIT', 50),
      imagePerUserLimit: envNumber('AI_IMAGE_PER_USER_LIMIT', 2),
      messagePerUserDailyLimit: envNumber('AI_MESSAGE_PER_USER_DAILY_LIMIT', 30),
      imageTimeoutMs: 120_000,
      dailyTokenLimit: envNumber('AI_DAILY_TOKEN_LIMIT', 1_000_000),
      cooldownSeconds: envNumber('AI_COOLDOWN_SECONDS', 5),
    },
    aiChannelId: process.env.AI_CHANNEL_ID || file.channels?.ai || '1568689660245450993',
    updateChannelId: process.env.UPDATE_CHANNEL_ID || file.channels?.updates || '1566490353748680814',
    // Role pinged when a new version is announced in the update channel (empty = no ping).
    updatePingRoleId: process.env.UPDATE_PING_ROLE_ID || file.roles?.updatePing || '',
    changelogChannelId: process.env.CHANGELOG_CHANNEL_ID || file.channels?.changelog || '1566490537006202880',
    botRepoChannelId: process.env.BOT_REPO_CHANNEL_ID || file.channels?.botRepo || '1568689855284777144',
    // Forum channel used by /suggest.
    suggestionChannelId: process.env.SUGGESTION_CHANNEL_ID || file.channels?.suggestions || '1566492469393227866',
    // Roles allowed to use suggestion staff actions such as /mark.
    suggestionStaffRoleIds: roleList(file.roles?.suggestionStaff, 'SUGGESTION_STAFF_ROLE_IDS', '1568020506123173960,1568020415903834132,1568034634116243456'),
    // Role given to every member who joins (set by /setup; 0 = disabled).
    autoRoleId: process.env.AUTO_ROLE_ID || file.roles?.autoRole || '1566953972290289764',
    // ScoutRadio: rename the voice channel while a track plays, and feed YouTube either a
    // cookies string or a cookies file (only needed for age-restricted / members-only links).
    radio: {
      renameChannel: process.env.RADIO_RENAME_CHANNEL !== 'false',
      channelPrefix: process.env.RADIO_CHANNEL_PREFIX || 'Radio',
      youtubeCookies: process.env.YOUTUBE_COOKIES || '',
      cookiesFile: process.env.YTDLP_COOKIES_FILE || '',
    },
    dataFile: process.env.SCOUT_DATA_FILE || path.join(__dirname, '..', 'data', 'store.json'),
    transcriptDir: path.join(__dirname, '..', 'data', 'transcripts'),
  };
}

let config = buildConfig();

// /setup stores these on the single server the bot runs for, and they win over the .env defaults
// so a change applies on the next read without editing the environment or restarting.
const storeOverrides = {
  aiChannelId: 'aiChannelId',
  botRepoChannelId: 'botRepoChannelId',
  autoRoleId: 'autoRoleId',
  updateChannelId: 'updateChannelId',
  updatePingRoleId: 'updatePingRoleId',
};

// The .env fallbacks are kept aside instead of being read from `config` itself, because the
// getters below overwrite those keys on `config`: a reload has to update the fallbacks, not try
// to assign a getter-only property (that throws "has only a getter").
let fallbacks = {};
function applyStoreGetters(source) {
  for (const [key, storeKey] of Object.entries(storeOverrides)) {
    fallbacks[key] = source[key];
    Object.defineProperty(config, key, {
      configurable: true,
      enumerable: true,
      get() {
        const saved = require('./storage').data.settings?.[storeKey];
        return saved ? String(saved) : fallbacks[key];
      },
    });
  }
}
applyStoreGetters(config);

// Reload environment-backed values without creating a second config object in modules that require it.
config.reload = () => {
  dotenv.config({ path: envPath, override: true });
  const fresh = buildConfig();
  const overridden = new Set(Object.keys(storeOverrides));
  for (const [key, value] of Object.entries(fresh)) {
    if (!overridden.has(key)) config[key] = value;
  }
  applyStoreGetters(fresh);
  return config;
};

module.exports = config;
