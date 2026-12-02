const store = require('./storage');
const levels = require('./levels');
const modlog = require('./modlog');
const punishments = require('./punishments');
const appeals = require('./appeals');
const suggestions = require('./suggestions');

// Aggregates everything the bot knows about one member of a guild: XP and level, message and
// voice activity, warnings, moderation history, open and past tickets, suggestions and appeals.
// The data comes from the guild record in store.json, so the report is instant and offline.
function memberStats(guildId, userId) {
  const guild = store.guild(guildId);
  const levelCfg = guild.levels ?? { users: {} };
  const levelRecord = levelCfg.users?.[userId] ?? null;

  const warnings = guild.warnings?.[userId] ?? [];
  const modlogEntries = (guild.modlog?.entries ?? []).filter((entry) => entry.userId === String(userId));

  const tickets = Object.values(guild.tickets ?? {}).filter((ticket) => ticket.userId === userId);
  const openTickets = tickets.filter((ticket) => !ticket.closedAt);

  const suggestionStore = suggestions.suggestionStore(guildId);
  const suggestionItems = Object.values(suggestionStore).filter((item) => item.userId === userId);

  const appealItems = Object.values(appeals.appealsOf(guildId).items).filter((item) => item.userId === userId);

  const feedback = (guild.feedback ?? []).filter((item) => item.userId === userId);

  const xp = levelRecord?.xp ?? 0;
  const progress = levels.progressOf(xp);

  const modActions = modlogEntries.filter((entry) => !['warn', 'unwarn', 'automod', 'automod_timeout'].includes(entry.action));

  return {
    userId,
    level: {
      xp,
      level: progress.level,
      nextLevelXp: progress.next,
      floorXp: progress.floor,
      messages: levelRecord?.messages ?? 0,
      voiceMs: levelRecord?.voiceMs ?? 0,
      rank: levelRecord ? levels.rankOf(levelCfg, userId) : null,
    },
    warnings: {
      active: warnings.length,
      entries: warnings.map((warning) => ({
        id: warning.id,
        reason: warning.reason,
        at: warning.at ?? null,
      })),
    },
    moderation: {
      total: modlogEntries.length,
      actions: modActions.length,
      recent: modlogEntries
        .slice()
        .sort((a, b) => b.at - a.at)
        .slice(0, 10)
        .map((entry) => ({
          id: entry.id,
          action: entry.action,
          label: modlog.labelOf(entry),
          reason: entry.reason,
          moderatorId: entry.moderatorId,
          at: entry.at,
        })),
    },
    tickets: {
      open: openTickets.length,
      total: tickets.length,
      list: tickets
        .slice()
        .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
        .slice(0, 10)
        .map((ticket) => ({
          channelId: ticket.channelId ?? null,
          channelName: ticket.channelName ?? null,
          type: ticket.type,
          priority: ticket.priority ?? 'normal',
          createdAt: ticket.createdAt ?? null,
          lastActivity: ticket.lastActivity ?? null,
          closedAt: ticket.closedAt ?? null,
        })),
    },
    suggestions: {
      total: suggestionItems.length,
      open: suggestionItems.filter((item) => !item.status || item.status === 'open').length,
      list: suggestionItems
        .slice()
        .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
        .slice(0, 10)
        .map((item) => ({
          threadId: item.threadId ?? null,
          title: item.title ?? null,
          status: item.status ?? 'open',
          createdAt: item.createdAt ?? null,
        })),
    },
    appeals: {
      total: appealItems.length,
      list: appealItems
        .slice()
        .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
        .slice(0, 10)
        .map((appeal) => ({
          id: appeal.id,
          reason: appeal.reason,
          status: appeal.status ?? 'pending',
          createdAt: appeal.createdAt ?? null,
        })),
    },
    punishments: {
      active: punishments.listPunishments(guildId, { activeOnly: true }).filter(
        (item) => item.userId === String(userId),
      ).length,
      list: punishments.listPunishments(guildId, { activeOnly: true }).filter(
        (item) => item.userId === String(userId),
      ).map((item) => ({
        id: item.id,
        type: item.type,
        reason: item.reason,
        expiresAt: item.expiresAt,
      })),
    },
    feedback: {
      count: feedback.length,
      average: feedback.length
        ? Math.round((feedback.reduce((sum, item) => sum + (item.rating ?? 0), 0) / feedback.length) * 10) / 10
        : null,
    },
  };
}

module.exports = { memberStats };

