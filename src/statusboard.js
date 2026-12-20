const { Events } = require('discord.js');
const config = require('./config');

const GREEN = '\u{1F7E2}';
const ORANGE = '\u{1F7E0}';
const RED = '\u{1F534}';
const DOT_RE = /^[\u{1F7E2}\u{1F534}\u{1F7E0}\u{1F7E1}]/u;
const STATUS_DOT = { up: GREEN, degraded: ORANGE, down: RED };
const CONFIRM_TRIES = 3;
const CONFIRM_DELAY_MS = 30_000;
const PROBE_TIMEOUT_MS = 15_000;

// A healthy response that still reports known problems counts as degraded (orange):
// JSON fields such as status/state/health or flags/counters like degraded/bugs/incidents.
const DEGRADED_TEXT = /degrad|warn|partial|bug|incident|issue|limited|slow|maint/i;

// key -> 'up' | 'degraded' | 'down'. Only the confirmed state is stored so a single blip never repaints.
const state = new Map();
let clientRef = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function services() {
  return Array.isArray(config.statusBoard?.services) ? config.statusBoard.services : [];
}

const serviceKey = (service) => String(service.key || service.label || service.channelId || '');

// Swaps the leading status dot in the channel name (🟢/🟠/🔴) or adds one when absent.
function withDot(name, status) {
  const dot = STATUS_DOT[status] || GREEN;
  const text = String(name || '');
  return DOT_RE.test(text) ? text.replace(DOT_RE, dot) : `${dot}] ${text}`;
}

// True when a JSON payload says the service is up but has known bugs / warnings.
function detectDegraded(data, depth = 0) {
  if (!data || typeof data !== 'object' || depth > 4) return false;
  if (Array.isArray(data)) return data.some((item) => detectDegraded(item, depth + 1));
  for (const key of ['degraded', 'hasBugs', 'bugs', 'incidents', 'outages', 'warnings']) {
    const value = data[key];
    if (value === true) return true;
    if (typeof value === 'number' && value > 0) return true;
    if (Array.isArray(value) && value.length > 0) return true;
  }
  for (const key of ['status', 'state', 'health']) {
    if (typeof data[key] === 'string' && DEGRADED_TEXT.test(data[key])) return true;
  }
  for (const key of ['services', 'components', 'apps', 'items']) {
    if (data[key] && detectDegraded(data[key], depth + 1)) return true;
  }
  return false;
}

const classify = (result) => (!result.ok ? 'down' : result.degraded ? 'degraded' : 'up');

// Any HTTP answer below 500 means the service is reachable: green, or orange if its JSON body
// reports known bugs. Only network errors and 5xx are down.
async function probe(service) {
  if (!service.url) return null;
  const headers = {};
  if (service.useAiKey && config.ai.apiKey) headers.Authorization = `Bearer ${config.ai.apiKey}`;
  try {
    const response = await fetch(service.url, {
      headers,
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (response.status >= 500) return { ok: false, status: response.status };
    let degraded = false;
    const text = await response.text().catch(() => '');
    if (/^\s*[[{]/.test(text)) {
      try {
        degraded = detectDegraded(JSON.parse(text));
      } catch {}
    }
    return { ok: true, status: response.status, degraded };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

// Requires the same verdict CONFIRM_TRIES times in a row before reporting a change.
async function confirm(service, expectedStatus) {
  let last = null;
  for (let i = 0; i < CONFIRM_TRIES; i++) {
    last = await probe(service);
    if (!last || classify(last) !== expectedStatus) return null;
    if (i < CONFIRM_TRIES - 1) await sleep(CONFIRM_DELAY_MS);
  }
  return last;
}

const STATE_REASON = {
  up: 'Service is back online',
  degraded: 'Service is up but has known bugs',
  down: 'Service is down',
};

async function renameChannel(channel, status) {
  if (!channel) return;
  const target = withDot(channel.name, status);
  if (target === channel.name) return;
  try {
    await channel.setName(target, STATE_REASON[status] || STATE_REASON.up);
  } catch (err) {
    console.error(`[statusboard] could not rename ${channel.name}: ${err.message}`);
  }
}

// Services with a url are probed; a service can also pin its status with `"state": "up" |
// "degraded" | "down"` in config.json (manual orange/red, no probe).
const isMonitored = (service) => Boolean(service.url || STATUS_DOT[service.state]);

async function updateCategory() {
  const category = clientRef?.channels?.cache?.get(String(config.statusBoard?.categoryId || ''));
  if (!category) return;
  const monitored = services().filter(isMonitored);
  if (!monitored.length) return;
  const statuses = monitored.map((service) => state.get(serviceKey(service)));
  const status = statuses.includes('down') ? 'down' : statuses.includes('degraded') ? 'degraded' : 'up';
  await renameChannel(category, status);
}

async function checkService(service) {
  const key = serviceKey(service);
  const manual = STATUS_DOT[service.state] ? service.state : null;
  const result = manual ? null : await probe(service);
  if (!manual && !result) return;
  const next = manual || classify(result);
  if (state.get(key) === next) return;

  if (!manual) {
    const confirmed = await confirm(service, next);
    if (!confirmed) return;
    if (state.get(key) === next) return;
  }

  state.set(key, next);
  const channel = clientRef?.channels?.cache?.get(String(service.channelId));
  await renameChannel(channel, next);
  await updateCategory();
  console.log(`[statusboard] ${service.label || key}: ${next}`);
}

// One-shot probe used by the /statusboard check command: skips the 3x confirmation and applies
// the result immediately so the board can be tested without waiting for the next poll.
async function checkNow() {
  const results = [];
  if (!clientRef) return results;

  for (const service of services().filter(isMonitored)) {
    const key = serviceKey(service);
    const manual = STATUS_DOT[service.state] ? service.state : null;
    let status = manual;
    let detail;
    if (manual) {
      detail = 'Pinned manually in config.json';
    } else {
      const result = await probe(service);
      if (!result) continue;
      status = classify(result);
      detail = result.reason || `HTTP ${result.status}`;
    }

    state.set(key, status);
    const channel = clientRef?.channels?.cache?.get(String(service.channelId));
    await renameChannel(channel, status);
    results.push({ key, label: service.label || key, status, detail, url: service.url || null });
  }

  await updateCategory();
  return results;
}

// Current confirmed status of every configured service, used by /status.
function snapshot() {
  return services().map((service) => {
    const key = serviceKey(service);
    return {
      key,
      label: service.label || key,
      status: state.get(key) || (STATUS_DOT[service.state] ? service.state : 'unknown'),
      url: service.url || null,
      channelId: service.channelId || null,
    };
  });
}

// True when the status board already watches the AI endpoint, so the health module should stop
// posting webhook alerts about it (the dot turns red instead).
function coversAiEndpoint() {
  if (config.statusBoard?.enabled === false) return false;
  return services().some((service) => (service.key === 'endpoint' || service.useAiKey) && isMonitored(service));
}

function register(client) {
  clientRef = client;
  if (config.statusBoard?.enabled === false) return;
  const monitored = services().filter(isMonitored);
  if (!monitored.length) {
    console.warn('Status board: no service has a url or state configured, board left unchanged.');
    return;
  }

  const pollMs = Math.max(30, Number(config.statusBoard?.pollSeconds) || 60) * 1000;
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    Promise.all(monitored.map((service) => checkService(service).catch(() => {})))
      .finally(() => { running = false; });
  };

  client.once(Events.ClientReady, () => {
    setTimeout(() => { run(); }, 15_000);
    setInterval(run, pollMs);
  });
}

module.exports = { register, coversAiEndpoint, checkNow, snapshot, state, detectDegraded, withDot };
