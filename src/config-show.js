const store = require('./storage');
const modlog = require('./modlog');
const levels = require('./levels');
const raids = require('./raid');
const antiphish = require('./antiphish');
const backups = require('./backups');
const config = require('./config');

// Collects every user-configurable setting in one snapshot: AI model & timeout, ticket & log caps,
// backup schedule, level caps, voice & raid thresholds and anti-phishing. Everything comes from the
// guild record in store.json, so this is instant and offline (no Discord cache needed).
function configShow(guildId) {
  const guild = store.guild(guildId);
  if (!guild) return null;

  const now = Date.now();

  const aiModel = store.data.settings?.aiModel ?? config.ai.model;
  const aiTimeout = store.data.settings?.aiTimeoutMs ?? config.ai.timeoutMs;

  const logsCap = Number(guild.logs?.cap ?? Infinity);
  const modlogCap = Number(guild.modlog?.cap ?? Infinity);

  const entries = guild.modlog?.entries ?? [];
  const entriesToday = entries.filter((e) => e.at > now - 86_400_000).length;

  const lastAutoBackupAt = guild.lastAutoBackupAt ? new Date(guild.lastAutoBackupAt).toISOString() : null;
  const nextBackupInMinutes = Math.max(
    0,
    Math.round((backups.AUTO_EVERY_MS - (now - (guild.lastAutoBackupAt ?? 0))) / 60_000),
  );

  const levelCfg = guild.levels ?? { users: {} };
  const voiceCfg = guild.voice ?? {};
  const raidCfg = raids.raidConfig(guildId);
  const antiphishCfg = antiphish.phishConfig(guildId);

  return {
    ai: { model: aiModel, timeoutMs: aiTimeout },
    logging: {
      logsCap: logsCap === Infinity ? 'unlimited' : logsCap,
      modlogCap: modlogCap === Infinity ? 'unlimited' : modlogCap,
      entriesToday,
    },
    backups: {
      lastAutoBackupAt,
      nextBackupInMinutes,
      autoEnabled: guild.autoBackup !== false,
    },
    levels: {
      cap: levelCfg.cap ?? 10000,
      minXp: levelCfg.minXp ?? 100,
    },
    voice: {
      modEnabled: voiceCfg.modEnabled !== false,
      joinThreshold: voiceCfg.joinThreshold ?? 5,
      joinWindowSeconds: voiceCfg.joinWindowSeconds ?? 30,
      speakThresholdSeconds: voiceCfg.speakThresholdSeconds ?? 30,
    },
    raids: {
      active: raids.isRaidActive(guildId),
      enabled: raidCfg.enabled !== false,
      endsAt: raidCfg.endsAt ?? null,
      actions: raidCfg.actions ?? 0,
    },
    antiphish: {
      enabled: antiphishCfg.enabled !== false,
      timeoutMinutes: antiphishCfg.timeoutMinutes ?? 0,
    },
  };
}

function formatConfigShow(data) {
  const lines = [
    `**AI** — Model: ${data.ai.model} · timeout ${data.ai.timeoutMs}ms`,
    `**Logs** — cap: ${data.logging.logsCap}. Modlog cap: ${data.logging.modlogCap}. Entries today: ${data.logging.entriesToday}`,
    `**Backups** — last: ${data.backups.lastAutoBackupAt || 'never'} · next: ${Math.max(0, data.backups.nextBackupInMinutes)} min · auto: ${data.backups.autoEnabled ? 'yes' : 'no'}`,
    `**Levels** — cap: ${data.levels.cap} · min XP: ${data.levels.minXp}`,
    `**Voice mod** — enabled: ${data.voice.modEnabled ? 'yes' : 'no'} · join threshold: ${data.voice.joinThreshold} · window: ${data.voice.joinWindowSeconds}s · speak threshold: ${data.voice.speakThresholdSeconds}s`,
    `**Raid** — active: ${data.raids.active ? 'yes' : 'no'} · enabled: ${data.raids.enabled ? 'yes' : 'no'} · ends: ${data.raids.endsAt ? new Date(data.raids.endsAt).toLocaleString() : 'unknown'} · actions: ${data.raids.actions}`,
    `**Anti-phish** — enabled: ${data.antiphish.enabled ? 'yes' : 'no'} · timeout: ${data.antiphish.timeoutMinutes} min`,
  ];
  return lines.join('\n');
}

module.exports = { configShow, formatConfigShow };
