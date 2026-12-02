const { ChannelType, PermissionFlagsBits } = require('discord.js');
const store = require('./storage');
const config = require('./config');
const levels = require('./levels');
const automod = require('./automod');
const raid = require('./raid');

// Server hygiene audit: a handful of cheap, cache-only checks that surface the things admins
// forget about (untopiced channels, empty roles, over-privileged roles, config gaps...). Everything
// reads from the guild cache and the store, so a run costs no API call and works while rate-limited.
const SEVERITY = { danger: 0, warn: 1, info: 2, ok: 3 };
const PENALTY = { danger: 15, warn: 8, info: 3, ok: 0 };
const DAY_MS = 86_400_000;

const ADMINISTRATOR = PermissionFlagsBits.Administrator;

function push(list, check) {
  if (!check.items) check.items = [];
  if (check.count === undefined) check.count = check.items.length;
  list.push(check);
  return check;
}

// Text channels where a topic would help: no topic and not a ticket/AI/system channel.
function untopicedChannels(guild) {
  const items = [...guild.channels.cache.values()]
    .filter(
      (channel) =>
        (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement) &&
        !channel.topic &&
        !channel.isThread(),
    )
    .map((channel) => ({ id: channel.id, name: channel.name }));
  return {
    id: 'untopiced',
    label: 'Text channels without a topic',
    severity: items.length > 12 ? 'warn' : 'info',
    items,
    hint: 'A topic shows in the channel header and helps members know what belongs there.',
  };
}

// Roles nobody holds. Managed (bot/integration) roles are skipped: Discord creates them empty.
function emptyRoles(guild) {
  const counts = new Map();
  for (const member of guild.members.cache.values()) {
    for (const role of member.roles.cache.values()) counts.set(role.id, (counts.get(role.id) ?? 0) + 1);
  }
  const items = [...guild.roles.cache.values()]
    .filter((role) => !role.managed && role.id !== guild.id && !counts.has(role.id))
    .map((role) => ({ id: role.id, name: role.name }));
  return {
    id: 'empty-roles',
    label: 'Roles with no members',
    severity: items.length > 8 ? 'warn' : 'info',
    items,
    hint: 'Unused roles clutter the picker and make permission audits harder.',
  };
}

// Roles holding Administrator. Necessary for a handful, dangerous when it spreads.
function adminRoles(guild) {
  const items = [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.id && role.permissions.has(ADMINISTRATOR))
    .map((role) => ({ id: role.id, name: `${role.name} (${role.members.size} member${role.members.size === 1 ? '' : 's'})` }));
  return {
    id: 'admin-roles',
    label: 'Roles with Administrator',
    severity: items.length > 4 ? 'danger' : items.length > 1 ? 'warn' : 'ok',
    items,
    hint: 'Administrator bypasses every permission check, including channel overwrites.',
  };
}

// @everyone should never be able to administer the server.
function everyoneDangerous(guild) {
  const every = guild.roles.everyone;
  const bad = [
    ['Administrator', PermissionFlagsBits.Administrator],
    ['Manage Server', PermissionFlagsBits.ManageGuild],
    ['Manage Roles', PermissionFlagsBits.ManageRoles],
    ['Ban Members', PermissionFlagsBits.BanMembers],
    ['Kick Members', PermissionFlagsBits.KickMembers],
  ].filter(([, flag]) => every.permissions.has(flag));
  return {
    id: 'everyone-dangerous',
    label: '@everyone has staff permissions',
    severity: bad.length ? 'danger' : 'ok',
    items: bad.map(([name]) => ({ name })),
    hint: 'Every member, including a freshly raided account, gets these instantly.',
  };
}

// Bots that only have @everyone have likely lost their configured role.
function rolelessBots(guild) {
  const items = [...guild.members.cache.values()]
    .filter((member) => member.user.bot && member.id !== guild.client.user?.id && member.roles.cache.size <= 1)
    .map((member) => ({ id: member.id, name: member.user.username }));
  return {
    id: 'roleless-bots',
    label: 'Bots without a dedicated role',
    severity: items.length ? 'warn' : 'ok',
    items,
    hint: 'Give each bot its own role so permissions stay manageable.',
  };
}

// Members who never registered a single message since levels started tracking.
function inactiveMembers(guild) {
  const cfg = levels.levelsConfig(guild.id);
  const seen = new Set(Object.keys(cfg.users ?? {}));
  const cutoff = Date.now() - 7 * DAY_MS;
  const items = [...guild.members.cache.values()]
    .filter((member) => {
      if (member.user.bot || member.id === guild.ownerId) return false;
      if (!member.joinedTimestamp || member.joinedTimestamp > cutoff) return false;
      return !seen.has(member.id);
    })
    .map((member) => ({ id: member.id, name: member.user.username }));
  return {
    id: 'inactive-members',
    label: 'Members with no message since joining (7d+)',
    severity: items.length > 25 ? 'info' : 'ok',
    items,
    hint: 'Candidates for pruning. Read-only: nothing is kicked from here.',
  };
}

// Channels with an empty category and categories nothing lives in.
function emptyCategories(guild) {
  const items = [...guild.channels.cache.values()]
    .filter((channel) => channel.type === ChannelType.GuildCategory && !channel.children?.size)
    .map((channel) => ({ id: channel.id, name: channel.name }));
  return { id: 'empty-categories', label: 'Empty categories', severity: 'info', items, hint: 'Safe to delete.' };
}

// Threads nobody has touched in a week: they show up in the archive forever.
function staleThreads(guild) {
  const cutoff = Date.now() - 7 * DAY_MS;
  const items = [...guild.channels.cache.values()]
    .filter((channel) => channel.isThread() && (channel.archived || channel.lastMessageTimestamp < cutoff))
    .map((channel) => ({ id: channel.id, name: channel.name }));
  return {
    id: 'stale-threads',
    label: 'Threads idle for 7 days or archived',
    severity: items.length > 20 ? 'info' : 'ok',
    items,
    hint: 'Deleting or locking them keeps the archive readable.',
  };
}

// Server-level protection switches Discord exposes.
function guildHardening(guild) {
  const items = [];
  if (!guild.mfaLevel) items.push({ name: 'Two-factor authentication is not required for moderators' });
  if (guild.verificationLevel < 2) items.push({ name: `Verification level is ${['none', 'low', 'medium', 'high', 'highest'][guild.verificationLevel] ?? 'unknown'}` });
  if (!guild.explicitContentFilter) items.push({ name: 'Explicit media filter is disabled' });
  return {
    id: 'hardening',
    label: 'Server protection settings',
    severity: items.length >= 2 ? 'warn' : items.length ? 'info' : 'ok',
    items,
    hint: 'Set in Server Settings > Moderation.',
  };
}

// Bot-side setup: missing log channel, welcomes off, and configured IDs that no longer exist.
// A dangling ID is the nastiest kind of gap because the feature keeps silently doing nothing.
function configGaps(guild) {
  const record = store.guild(guild.id);
  const items = [];
  if (!record.logChannelId) items.push({ name: 'No log channel set', fix: '/setup logs' });
  else if (!guild.channels.cache.has(record.logChannelId)) {
    items.push({ name: 'Log channel was deleted', fix: '/setup logs' });
  }

  const welcome = record.welcome;
  if (welcome?.enabled !== false) {
    if (welcome?.channelId && !guild.channels.cache.has(welcome.channelId)) {
      items.push({ name: 'Welcome channel was deleted', fix: '/setup welcome' });
    } else if (!welcome?.channelId && !guild.systemChannelId) {
      items.push({ name: 'Welcome messages have nowhere to go (no channel, no system channel)', fix: '/setup welcome' });
    }
  }

  if (record.ticketCategoryId && !guild.channels.cache.has(record.ticketCategoryId)) {
    items.push({ name: 'Ticket category was deleted', fix: '/setup show' });
  }

  const aiChannelId = config.aiChannelId;
  if (aiChannelId && !guild.channels.cache.has(aiChannelId)) {
    items.push({ name: 'AI channel points to a deleted channel', fix: '/setup ai' });
  }

  return {
    id: 'config-gaps',
    label: 'Bot configuration gaps',
    severity: items.length >= 2 ? 'warn' : items.length ? 'info' : 'ok',
    items,
    hint: 'These features stay inert until they are configured, and silently do nothing if the target disappears.',
  };
}

// Moderation coverage: is the server actually protected right now?
function protection(guild) {
  const items = [];
  const ac = automod.automodConfig(guild.id);
  const rc = raid.raidConfig(guild.id);
  if (!ac.enabled) items.push({ name: 'Blocked-word filter is off', fix: '/automod' });
  if (!ac.words?.length) items.push({ name: 'Blocked-word list is empty', fix: '/automod' });
  if (raid.isRaidActive(guild.id)) items.push({ name: 'Raid mode is currently active' });
  if (!rc.autoEnabled) items.push({ name: 'Automatic raid detection is off', fix: '/raid auto' });
  return {
    id: 'protection',
    label: 'Moderation coverage',
    severity: items.length >= 2 ? 'warn' : items.length ? 'info' : 'ok',
    items,
    hint: 'Invite filtering and anti-phishing are always on and are not listed here.',
  };
}

const CHECKS = [
  everyoneDangerous,
  adminRoles,
  rolelessBots,
  guildHardening,
  protection,
  configGaps,
  untopicedChannels,
  emptyRoles,
  emptyCategories,
  staleThreads,
  inactiveMembers,
];

// Runs every check and scores the server out of 100. `only` filters to one severity.
function auditGuild(guild, { only = null } = {}) {
  const results = CHECKS.map((check) => {
    const result = check(guild);
    // An empty check means there is nothing to report, whatever severity the check would use.
    if (!result.items.length) result.severity = 'ok';
    return result;
  });
  const issues = results.filter((check) => check.severity !== 'ok');
  const failed = results.filter((check) => check.severity === 'danger').length;
  const warnings = results.filter((check) => check.severity === 'warn').length;
  const notes = results.filter((check) => check.severity === 'info').length;

  let score = 100;
  for (const check of results) score -= PENALTY[check.severity] ?? 0;
  score = Math.max(0, Math.min(100, score));

  const ordered = [...results]
    .filter((check) => !only || check.severity === only)
    .sort((a, b) => (SEVERITY[a.severity] ?? 9) - (SEVERITY[b.severity] ?? 9));

  return {
    guildId: guild.id,
    guildName: guild.name,
    at: Date.now(),
    score,
    grade: score >= 90 ? 'excellent' : score >= 75 ? 'good' : score >= 55 ? 'fair' : 'poor',
    counts: { danger: failed, warn: warnings, info: notes, ok: results.length - issues.length },
    totalIssues: results.reduce((sum, check) => sum + check.items.length, 0),
    checks: ordered,
    results,
  };
}

module.exports = { auditGuild, SEVERITY };
