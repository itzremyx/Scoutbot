const path = require('path');
const dotenv = require('dotenv');

const envPath = path.join(__dirname, '..', '.env');
dotenv.config({ path: envPath });

const envNumber = (name, fallback) => {
  const raw = process.env[name]?.trim();
  const value = Number(raw);
  return raw && Number.isFinite(value) ? value : fallback;
};

// Secrets pasted into config files often keep spaces, newlines or surrounding quotes.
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

// All settings live in config.json at the repo root: secrets, channels, roles, models, limits.
// This file is git-ignored because it holds tokens, so a fresh clone uses config.example.json
// as a template. `.env` is still read when present so deploy-injected values keep working, and
// environment variables always win over config.json (same as before).
function readFileConfig() {
  try {
    return JSON.parse(require('fs').readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`Config: could not read config.json: ${err.message}`);
    return {};
  }
}

// Returns the first usable value: a non-empty env var, then a config.json value, then the default.
function pick(envName, fileValue, fallback) {
  const raw = process.env[envName];
  if (raw !== undefined && String(raw).trim() !== '') return String(raw).trim();
  if (fileValue !== undefined && fileValue !== null && fileValue !== '') return fileValue;
  return fallback;
}

// config.json stores lists as arrays; .env uses a comma-separated string. Env wins when set.
function roleList(fileValue, envName, fallback) {
  const envValue = process.env[envName];
  const source = envValue
    ? envValue.split(',')
    : (Array.isArray(fileValue) && fileValue.length ? fileValue : fallback.split(','));
  return source.map((id) => String(id).trim()).filter(Boolean);
}

function pickBool(envName, fileValue, fallback) {
  const raw = process.env[envName];
  if (raw !== undefined && String(raw).trim() !== '') return String(raw).trim() !== 'false';
  if (typeof fileValue === 'boolean') return fileValue;
  return fallback;
}

function buildConfig() {
  const file = readFileConfig();
  const secrets = file.secrets || {};

  const chatBaseUrl = String(pick('AI_BASE_URL', file.ai?.baseUrl, 'https://scoutcode.dev/v1')).replace(/\/+$/, '');
  const imageBaseUrl = String(pick('AI_IMAGE_BASE_URL', file.ai?.imageBaseUrl, chatBaseUrl)).replace(/\/+$/, '');
  const siteUrl = String(
    pick('SCOUTCODE_SITE_URL', file.siteUrl, chatBaseUrl.replace(/\/v1\/?$/, '')),
  ).replace(/\/+$/, '');

  return {
    token: pick('DISCORD_TOKEN', secrets.discordToken),
    githubToken: cleanSecret(pick('GITHUB_TOKEN', secrets.githubToken)) || undefined,
    // Repository watched for changelogs and used as the tracker for /report issues.
    githubRepo: pick('GITHUB_REPO', file.githubRepo, 'itzremyx/Scoutbot'),
    discordBotSecret: cleanSecret(pick('DISCORD_BOT_SECRET', secrets.discordBotSecret)),
    siteUrl,
    owner: {
      name: file.owner?.name || 'Gentra',
      id: pick('BOT_OWNER_ID', file.owner?.id, '1561860035158736898'),
    },
    // The single Discord server this installation runs for. Used to register slash commands
    // and as the fallback target for DM appeals.
    mainGuildId: pick('MAIN_GUILD_ID', file.mainGuildId, '1565465623910424586'),
    // Health alerts: a Discord webhook (works even before login) and an optional external
    // heartbeat URL (e.g. healthchecks.io) pinged every 5 minutes.
    alertWebhookUrl: pick('ALERT_WEBHOOK_URL', file.alerts?.webhookUrl, ''),
    healthcheckUrl: pick('HEALTHCHECK_URL', file.alerts?.healthcheckUrl, ''),
    // External integration webhook: called when a ticket closes so an external workflow
    // (GitHub, Trello, Notion, Zapier...) can archive the ticket.
    ticketWebhookUrl: pick('TICKET_WEBHOOK_URL', file.ticketWebhook?.url, ''),
    ticketWebhookSecret: cleanSecret(pick('TICKET_WEBHOOK_SECRET', secrets.ticketWebhookSecret || file.ticketWebhook?.secret)),
    // Live status board: one voice channel per service whose leading 🟢/🔴 is repainted when the
    // service goes down or comes back. The category dot turns red if any service is down.
    statusBoard: {
      enabled: pickBool('STATUS_BOARD_ENABLED', file.statusBoard?.enabled, true),
      categoryId: pick('STATUS_BOARD_CATEGORY_ID', file.statusBoard?.categoryId, ''),
      pollSeconds: envNumber('STATUS_BOARD_POLL_SECONDS', Number(file.statusBoard?.pollSeconds) || 60),
      services: Array.isArray(file.statusBoard?.services) ? file.statusBoard.services : [],
    },
    // Minimal read-only status dashboard. Disabled unless a token is set.
    // DASHBOARD_PORT wins; otherwise fall back to the panel's allocated PORT (Enzonic exports
    // SERVER_PORT as PORT), so the page is reachable through the server's public allocation.
    dashboard: {
      port: envNumber('DASHBOARD_PORT', envNumber('PORT', Number(file.dashboard?.port) || 3000)),
      token: pick('DASHBOARD_TOKEN', secrets.dashboardToken || file.dashboard?.token, ''),
    },
    defaultPersonality: 'A professional support assistant: polite, factual and helpful. You answer the question that was asked and nothing more.',
    // Pinged when the AI cannot help. Empty if SUPPORT_USER_ID is not set: the bot never pings
    // a stranger just because an operator forgot to configure their own support contact.
    // The 3 main support role IDs pinged when the assistant cannot resolve a ticket.
    supportRoleIds: roleList(file.roles?.support, 'SUPPORT_ROLE_IDS', '1568020506123173960,1568020415903834132,1568034634116243456'),
    supportUserId: pick('SUPPORT_USER_ID', file.supportUserId, ''),
    ai: {
      apiKey: pick('AI_API_KEY', secrets.aiApiKey),
      baseUrl: chatBaseUrl,
      model: pick('AI_MODEL', file.ai?.model, 'minimax-m3.1-flash'),
      // The fallback model must exist on AI_BASE_URL. If you switch to a different OpenAI-compatible
      // endpoint that does not serve nemotron-3.5-super-vl, set AI_MODEL_FALLBACK to a model it does serve.
      fallbackModel: pick('AI_MODEL_FALLBACK', file.ai?.fallbackModel, 'nemotron-3.5-super-vl'),
      visionModel: pick('AI_VISION_MODEL', file.ai?.visionModel, 'auto'),
      reasoningEffort: pick('AI_REASONING_EFFORT', file.ai?.reasoningEffort, 'medium'),
      maxTokens: 2048,
      timeoutMs: 180_000,
      imageModel: pick('AI_IMAGE_MODEL', file.ai?.imageModel, 'gpt-5-mini-image'),
      imageBaseUrl,
      imageEndpoint: pick('AI_IMAGE_ENDPOINT', file.ai?.imageEndpoint, '/images/generations'),
      imageApiKey: cleanSecret(pick('AI_IMAGE_API_KEY', secrets.aiImageApiKey)) || pick('AI_API_KEY', secrets.aiApiKey),
      imageDailyLimit: envNumber('AI_IMAGE_DAILY_LIMIT', Number(file.ai?.imageDailyLimit) || 50),
      imagePerUserLimit: envNumber('AI_IMAGE_PER_USER_LIMIT', Number(file.ai?.imagePerUserLimit) || 2),
      messagePerUserDailyLimit: envNumber('AI_MESSAGE_PER_USER_DAILY_LIMIT', 30),
      imageTimeoutMs: 120_000,
      dailyTokenLimit: envNumber('AI_DAILY_TOKEN_LIMIT', Number(file.ai?.dailyTokenLimit) || 1_000_000),
      cooldownSeconds: envNumber('AI_COOLDOWN_SECONDS', Number(file.ai?.cooldownSeconds) || 5),
    },
    // Hours of inactivity before an open ticket is closed automatically (also editable live from
    // the dashboard, which stores its own value on the guild record).
    ticketInactiveHours: envNumber('TICKET_INACTIVE_HOURS', Number(file.ticketInactiveHours) || 92),
    // Hours before the automatic close when a "closing soon" notice is posted in the ticket.
    // 0 disables the notice. Also editable live from the dashboard.
    ticketInactiveNoticeHours: envNumber('TICKET_INACTIVE_NOTICE_HOURS', file.ticketInactiveNoticeHours === undefined ? 12 : Number(file.ticketInactiveNoticeHours)),
    aiChannelId: pick('AI_CHANNEL_ID', file.channels?.ai, '1568689660245450993'),
    updateChannelId: pick('UPDATE_CHANNEL_ID', file.channels?.updates, '1566490353748680814'),
    // Role pinged when a new version is announced in the update channel (empty = no ping).
    updatePingRoleId: pick('UPDATE_PING_ROLE_ID', file.roles?.updatePing, ''),
    changelogChannelId: pick('CHANGELOG_CHANNEL_ID', file.channels?.changelog, '1566490537006202880'),
    botRepoChannelId: pick('BOT_REPO_CHANNEL_ID', file.channels?.botRepo, '1568689855284777144'),
    // Forum channel used by /suggest.
    suggestionChannelId: pick('SUGGESTION_CHANNEL_ID', file.channels?.suggestions, '1566492469393227866'),
    // Roles allowed to use suggestion staff actions such as /mark.
    suggestionStaffRoleIds: roleList(file.roles?.suggestionStaff, 'SUGGESTION_STAFF_ROLE_IDS', '1568020506123173960,1568020415903834132,1568034634116243456'),
    // Role given to every member who joins (set by /setup; 0 = disabled).
    autoRoleId: pick('AUTO_ROLE_ID', file.roles?.autoRole, '1566953972290289764'),
    // ScoutRadio: rename the voice channel while a track plays, and feed YouTube either a
    // cookies string or a cookies file (only needed for age-restricted / members-only links).
    radio: {
      renameChannel: pickBool('RADIO_RENAME_CHANNEL', file.radio?.renameChannel, true),
      channelPrefix: pick('RADIO_CHANNEL_PREFIX', file.radio?.channelPrefix, 'Radio'),
      youtubeCookies: pick('YOUTUBE_COOKIES', file.radio?.youtubeCookies, ''),
      cookiesFile: pick('YTDLP_COOKIES_FILE', file.radio?.cookiesFile, ''),
    },
    dataFile: process.env.SCOUT_DATA_FILE || file.dataFile || path.join(__dirname, '..', 'data', 'store.json'),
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

// The .env/config.json fallbacks are kept aside instead of being read from `config` itself, because
// the getters below overwrite those keys on `config`: a reload has to update the fallbacks, not try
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
