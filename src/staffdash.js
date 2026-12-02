const store = require('./storage');
const modlog = require('./modlog');
const punishments = require('./punishments');
const suggestions = require('./suggestions');
const appeals = require('./appeals');
const config = require('./config');

const SUPPORT_ROLE_IDS = new Set(String(config.supportRoleIds ?? '').split(',').filter(Boolean));

// Cockpit for the moderation team: what is waiting, what is expiring, who is online and what
// the staff did recently. Everything is read from the guild record, so the board is instant.
function staffDashboard(guild) {
  const guildId = guild.id;
  const settings = store.guild(guildId);
  const now = Date.now();

  // Tickets waiting for a human, oldest first: those are the ones that matter.
  const openTickets = Object.entries(settings.tickets ?? {})
    .filter(([, ticket]) => !ticket.closedAt)
    .map(([channelId, ticket]) => ({
      channelId,
      channelName: ticket.channelName ?? null,
      type: ticket.type,
      priority: ticket.priority ?? 'normal',
      userId: ticket.userId,
      createdAt: ticket.createdAt ?? null,
      lastActivity: ticket.lastActivity ?? null,
      humanRequested: Boolean(ticket.humanRequested),
      staffReplied: Boolean(ticket.staffReplied),
      ageMs: ticket.createdAt ? now - ticket.createdAt : 0,
      idleMs: ticket.lastActivity ? now - ticket.lastActivity : 0,
    }))
    .sort((a, b) => b.ageMs - a.ageMs);

  const waiting = openTickets.filter((ticket) => !ticket.staffReplied);
  const urgent = waiting.filter((ticket) => ticket.priority === 'urgent' || ticket.priority === 'high');

  // Open suggestions and appeals waiting for a decision.
  const suggestionStats = suggestions.getSuggestionStats(guildId);
  const openSuggestions = Object.values(suggestions.suggestionStore(guildId))
    .filter((item) => ['open', 'in_progress', 'approved', 'waiting_for_review'].includes(item.status ?? 'open'))
    .map((item) => ({
      threadId: item.threadId ?? null,
      title: item.title ?? null,
      status: item.status ?? 'open',
      userId: item.userId ?? null,
      createdAt: item.createdAt ?? null,
      ageMs: item.createdAt ? now - item.createdAt : 0,
    }))
    .sort((a, b) => b.ageMs - a.ageMs);

  const openAppeals = Object.values(appeals.appealsOf(guildId).items)
    .filter((appeal) => appeal.status === 'open')
    .map((appeal) => ({
      id: appeal.id,
      userId: appeal.userId,
      reason: appeal.reason,
      createdAt: appeal.createdAt ?? null,
      ageMs: appeal.createdAt ? now - appeal.createdAt : 0,
    }))
    .sort((a, b) => b.ageMs - a.ageMs);

  // Active punishments, soonest expiry first: those expiring in the next hour need attention.
  const activePunishments = punishments.listPunishments(guildId, { activeOnly: true }).map((item) => ({
    id: item.id,
    type: item.type,
    userId: item.userId,
    reason: item.reason,
    expiresAt: item.expiresAt,
    expiresInMs: item.expiresAt - now,
  }));

  // Recent moderator actions from the modlog.
  const recentActions = (settings.modlog?.entries ?? [])
    .slice()
    .sort((a, b) => b.at - a.at)
    .slice(0, 12)
    .map((entry) => ({
      id: entry.id,
      userId: entry.userId,
      action: entry.action,
      label: modlog.labelOf(entry),
      moderatorId: entry.moderatorId,
      at: entry.at,
    }));

  // Staff members currently connected, with their role names.
  const onlineStaff = [];
  for (const member of guild.members.cache.values()) {
    if (member.user.bot) continue;
    const isStaff =
      member.id === guild.ownerId ||
      member.permissions?.has('Administrator') ||
      member.permissions?.has('ModerateMembers') ||
      member.roles.cache.some((role) => SUPPORT_ROLE_IDS.has(role.id));
    if (!isStaff) continue;
    const status = member.presence?.status ?? 'offline';
    if (status === 'offline') continue;
    onlineStaff.push({
      id: member.id,
      username: member.user.username,
      status,
      roles: member.roles.cache
        .filter((role) => role.id !== guild.id)
        .sort((a, b) => b.position - a.position)
        .slice(0, 3)
        .map((role) => role.name),
    });
  }

  return {
    tickets: {
      open: openTickets.length,
      waiting: waiting.length,
      urgent: urgent.length,
      oldest: waiting.slice(0, 5),
    },
    suggestions: { ...suggestionStats, waiting: openSuggestions.slice(0, 5) },
    appeals: { open: openAppeals.length, waiting: openAppeals.slice(0, 5) },
    punishments: {
      active: activePunishments.length,
      expiringSoon: activePunishments.filter((item) => item.expiresInMs < 3_600_000).length,
      list: activePunishments.slice(0, 5),
    },
    onlineStaff,
    recentActions,
  };
}

module.exports = { staffDashboard };
