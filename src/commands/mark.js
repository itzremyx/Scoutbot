const {
  ActionRowBuilder,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { closeThread, reopenThread } = require('../suggestionClose');
const { ensureMarkTags, applyStatusTag } = require('../suggestionTags');
const { hasMarkRole } = require('../suggestionPermissions');
const { getSuggestion, setSuggestionStatus } = require('../suggestions');
const { makeEmbed, sendLog } = require('../utils');

const ACTIONS = [
  ['done', 'Mark the suggestion as done and archive it', 'Done'],
  ['in-progress', 'Mark the suggestion as in progress', 'In Progress'],
  ['approved', 'Approve the suggestion', 'Approved'],
  ['waiting-for-review', 'Put the suggestion back in review', 'Waiting for Review'],
  ['declined', 'Decline the suggestion with a required reason', 'Declined'],
  ['duplicate', 'Archive this suggestion as an old duplicate post', 'Duplicate'],
];

function reasonModal(action, threadId) {
  return new ModalBuilder()
    .setCustomId(`mark:reason:${action}:${threadId}`)
    .setTitle(action === 'duplicate' ? 'Mark as duplicate' : 'Decline this suggestion')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('reason')
          .setLabel('Reason (sent to the author)')
          .setStyle(TextInputStyle.Paragraph)
          .setPlaceholder(action === 'duplicate' ? 'Link or explain the original post.' : 'Why is this suggestion declined?')
          .setMaxLength(1000)
          .setRequired(true),
      ),
    );
}

const dataBuilder = new SlashCommandBuilder()
  .setName('mark')
  .setDescription('Set a suggestion status (staff)');

for (const [name, description] of ACTIONS) {
  dataBuilder.addSubcommand((subcommand) => subcommand.setName(name).setDescription(description));
}
dataBuilder.addSubcommand((subcommand) => subcommand.setName('reopen').setDescription('Reopen an archived suggestion and return it to In Progress'));

async function logStatus(guild, channel, user, status, reason = null) {
  await sendLog(guild, {
    embeds: [
      makeEmbed(
        'info',
        'Suggestion status changed',
        `**Post:** ${channel.name}\n**Status:** ${status}\n**Changed by:** <@${user.id}>${reason ? `\n**Reason:** ${reason}` : ''}`,
      ),
    ],
  });
}

module.exports = {
  guildOnly: true,
  data: dataBuilder,

  async execute(interaction) {
    if (!hasMarkRole(interaction.member)) {
      return interaction.reply({ content: 'You need a staff role to use /mark.', flags: MessageFlags.Ephemeral });
    }
    if (!interaction.guild || !interaction.channel) {
      return interaction.reply({ content: 'Use /mark inside a server thread.', flags: MessageFlags.Ephemeral });
    }

    const channel = interaction.channel;
    if (!channel.isThread() || !channel.parent || channel.parent.type !== ChannelType.GuildForum) {
      return interaction.reply({ content: 'Use /mark inside a forum thread.', flags: MessageFlags.Ephemeral });
    }

    const action = interaction.options.getSubcommand();
    const suggestion = getSuggestion(interaction.guild.id, channel.id);

    if (action === 'reopen') {
      const result = await reopenThread(
        channel,
        `Reopened by ${interaction.user.username}`,
        `This suggestion was reopened by ${interaction.user.username} and is back in progress.`,
      );
      if (!result.unlockedOk || !result.unarchivedOk) {
        return interaction.reply({ content: 'I could not fully reopen this suggestion.', flags: MessageFlags.Ephemeral });
      }
      if (suggestion) setSuggestionStatus(interaction.guild.id, channel.id, 'open', interaction.user.id, 'Reopened');
      await logStatus(interaction.guild, channel, interaction.user, 'In Progress');
      return interaction.reply({ content: 'Suggestion reopened and marked In Progress.', flags: MessageFlags.Ephemeral });
    }

    const actionInfo = ACTIONS.find(([name]) => name === action);
    if (!actionInfo) return interaction.reply({ content: 'Unknown suggestion status.', flags: MessageFlags.Ephemeral });
    const [, , tagName] = actionInfo;
    await ensureMarkTags(channel.parent);

    if (action === 'declined' || action === 'duplicate') {
      return interaction.showModal(reasonModal(action, channel.id));
    }

    const tagged = await applyStatusTag(channel, tagName);
    if (!tagged) return interaction.reply({ content: 'I could not apply that status tag.', flags: MessageFlags.Ephemeral });

    if (action === 'done') {
      await closeThread(
        channel,
        `Accepted via /mark by ${interaction.user.username}`,
        `Suggestion marked Done by ${interaction.user.username}; this thread is now locked and archived.`,
      );
      if (suggestion) setSuggestionStatus(interaction.guild.id, channel.id, 'accepted', interaction.user.id);
      await logStatus(interaction.guild, channel, interaction.user, 'Done');
      return interaction.reply({ content: 'Suggestion marked Done and archived.', flags: MessageFlags.Ephemeral });
    }

    const status = action.replaceAll('-', '_');
    if (suggestion) setSuggestionStatus(interaction.guild.id, channel.id, status, interaction.user.id);
    await logStatus(interaction.guild, channel, interaction.user, tagName);
    return interaction.reply({ content: `Suggestion marked **${tagName}**.`, flags: MessageFlags.Ephemeral });
  },
};
