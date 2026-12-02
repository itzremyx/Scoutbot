const { PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { memberStats } = require('../memberstats');
const { fail, hasPerm, makeEmbed, truncate, formatDuration } = require('../utils');

const VIEW_OTHERS = PermissionFlagsBits.ModerateMembers;

function formatWhen(timestamp) {
  if (!timestamp) return 'unknown';
  return `<t:${Math.floor(timestamp / 1000)}:f>`;
}

module.exports = {
  guildOnly: true,

  data: new SlashCommandBuilder()
    .setName('memberstats')
    .setDescription('Full activity and moderation profile of a member')
    .addUserOption((option) =>
      option.setName('member').setDescription('Member to inspect').setRequired(false),
    ),

  async execute(interaction) {
    const target = interaction.options.getUser('member') ?? interaction.user;
    const isSelf = target.id === interaction.user.id;

    if (!isSelf && !hasPerm(interaction, VIEW_OTHERS)) {
      return fail(interaction, 'You need **Moderate Members** to inspect another member.');
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const stats = memberStats(interaction.guild.id, target.id);

    const accountAge = target.createdTimestamp
      ? Math.floor((Date.now() - target.createdTimestamp) / 86_400_000)
      : null;
    const joinedAge = target.member?.joinedTimestamp
      ? Math.floor((Date.now() - target.member.joinedTimestamp) / 86_400_000)
      : null;

    const profile = [
      `**Level:** ${stats.level.level} — ${stats.level.xp} XP (rank **#${stats.level.rank ?? '—'}**)`,
      `**Messages:** ${stats.level.messages} • **Voice:** ${formatDuration(stats.level.voiceMs)}`,
      `**Next level:** ${stats.level.nextLevelXp - stats.level.xp} XP to go`,
      `**Account age:** ${accountAge !== null ? `${accountAge} days` : 'unknown'}`,
      `**Joined:** ${joinedAge !== null ? `${joinedAge} days ago` : 'unknown'}`,
    ].join('\n');

    const moderation = [
      `**Active warnings:** ${stats.warnings.active}`,
      `**Moderation actions:** ${stats.moderation.actions} (${stats.moderation.total} log entries)`,
      `**Active punishments:** ${stats.punishments.active}`,
      `**Tickets:** ${stats.tickets.open} open / ${stats.tickets.total} total`,
      `**Suggestions:** ${stats.suggestions.open} open / ${stats.suggestions.total} total`,
      `**Appeals:** ${stats.appeals.total}`,
      `**Feedback:** ${stats.feedback.count} rating(s)${stats.feedback.average !== null ? ` — average ${stats.feedback.average}/5` : ''}`,
    ].join('\n');

    const recent = stats.moderation.recent.slice(0, 5);
    const recentText = recent.length
      ? recent
          .map(
            (entry) =>
              `• ${formatWhen(entry.at)} — **${entry.label}**${entry.reason ? `: ${truncate(entry.reason, 90)}` : ''}${
                entry.moderatorId ? ` (by <@${entry.moderatorId}>)` : ''
              }`,
          )
          .join('\n')
      : 'No moderation action recorded.';

    const openTickets = stats.tickets.list.filter((ticket) => !ticket.closedAt).slice(0, 5);
    const ticketText = openTickets.length
      ? openTickets
          .map(
            (ticket) =>
              `• ${ticket.channelName ? `<#${ticket.channelId}>` : `ticket #${ticket.channelId}`} — ${ticket.type} (${ticket.priority}), last activity ${formatWhen(ticket.lastActivity)}`,
          )
          .join('\n')
      : 'No open ticket.';

    return interaction.editReply({
      embeds: [
        makeEmbed(
          'info',
          `Profile — ${target.username}`,
          `**${profile}**\n\n**${moderation}**\n\n**Recent moderation**\n${recentText}\n\n**Open tickets**\n${ticketText}`,
        ),
      ],
    });
  },
};
