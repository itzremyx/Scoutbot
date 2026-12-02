const { PermissionFlagsBits, SlashCommandBuilder, MessageFlags } = require('discord.js');
const { staffDashboard } = require('../staffdash');
const { fail, hasPerm, makeEmbed, truncate, formatDuration } = require('../utils');

const STAFF = PermissionFlagsBits.ModerateMembers;

function when(timestamp) {
  if (!timestamp) return 'unknown';
  return `<t:${Math.floor(timestamp / 1000)}:R>`;
}

module.exports = {
  guildOnly: true,

  data: new SlashCommandBuilder()
    .setName('staff')
    .setDescription('Staff cockpit: waiting tickets, appeals, suggestions and expiring punishments')
    .setDefaultMemberPermissions(STAFF),

  async execute(interaction) {
    if (!hasPerm(interaction, STAFF)) return fail(interaction, 'You need **Moderate Members** to open the staff board.');

    const data = staffDashboard(interaction.guild);

    const ticketsText = data.tickets.waiting
      ? data.tickets.waiting
          .map(
            (ticket) =>
              `• ${ticket.channelName ? `<#${ticket.channelId}>` : `ticket #${ticket.channelId}`} — **${ticket.type}** / ${ticket.priority} — waiting ${when(ticket.createdAt)}${
                ticket.humanRequested ? ' — 🙋 human requested' : ''
              }`,
          )
          .join('\n')
      : 'No ticket waiting.';

    const appealsText = data.appeals.waiting.length
      ? data.appeals.waiting
          .map((appeal) => `• #${appeal.id} — <@${appeal.userId}> — ${truncate(appeal.reason ?? '', 70)} — ${when(appeal.createdAt)}`)
          .join('\n')
      : 'No appeal waiting.';

    const suggestionsText = data.suggestions.waiting.length
      ? data.suggestions.waiting
          .map((item) => `• ${item.threadId ? `<#${item.threadId}>` : item.title} — ${item.status} — ${when(item.createdAt)}`)
          .join('\n')
      : 'No suggestion waiting.';

    const punishmentsText = data.punishments.list.length
      ? data.punishments.list
          .map((item) => `• **${item.type}** <@${item.userId}> — expires ${when(item.expiresAt)}`)
          .join('\n')
      : 'No active punishment.';

    const staffText = data.onlineStaff.length
      ? data.onlineStaff.map((member) => `• <@${member.id}> — ${member.status}${member.roles.length ? ` (${member.roles.join(', ')})` : ''}`).join('\n')
      : 'No staff online.';

    const recentText = data.recentActions.length
      ? data.recentActions
          .slice(0, 6)
          .map((entry) => `• ${when(entry.at)} — **${entry.label}** <@${entry.userId}>${entry.moderatorId ? ` by <@${entry.moderatorId}>` : ''}`)
          .join('\n')
      : 'No recent action.';

    const summary = [
      `**Tickets** — ${data.tickets.open} open, **${data.tickets.waiting}** waiting${data.tickets.urgent ? `, **${data.tickets.urgent} urgent**` : ''}`,
      `**Appeals** — ${data.appeals.open} open`,
      `**Suggestions** — ${data.suggestions.open ?? 0} open`,
      `**Punishments** — ${data.punishments.active} active${data.punishments.expiringSoon ? `, ${data.punishments.expiringSoon} expiring within the hour` : ''}`,
      `**Staff online** — ${data.onlineStaff.length}`,
    ].join('\n');

    return interaction.reply({
      embeds: [
        makeEmbed(
          'info',
          'Staff board',
          `${summary}\n\n**⏳ Tickets waiting**\n${ticketsText}\n\n**📨 Appeals**\n${appealsText}\n\n**💡 Suggestions**\n${suggestionsText}\n\n**⏱ Punishments**\n${punishmentsText}\n\n**🟢 Staff online**\n${staffText}\n\n**🧾 Recent actions**\n${recentText}`,
        ),
      ],
      flags: require('discord.js').MessageFlags.Ephemeral,
    });
  },
};
