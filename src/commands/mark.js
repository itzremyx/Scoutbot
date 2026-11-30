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
const { begin, end } = require('../suggestionActions');
const { notifySuggestionAuthor } = require('../suggestionNotifications');
const { getSuggestion, getSuggestionHistory, setSuggestionStatus } = require('../suggestions');
const { makeEmbed, sendLog } = require('../utils');

const ACTIONS = [
  ['done', 'Mark the suggestion as done and archive it', 'Done'],
  ['in-progress', 'Mark the suggestion as in progress', 'In Progress'],
  ['approved', 'Approve the suggestion', 'Approved'],
  ['waiting-for-review', 'Put the suggestion back in review', 'Waiting for Review'],
  ['declined', 'Decline the suggestion with a required reason', 'Declined'],
  ['duplicate', 'Archive this suggestion as an old duplicate post', 'Duplicate'],
];
const TERMINAL_STATUSES = new Set(['accepted', 'done', 'declined', 'duplicate']);

function reasonModal(action, threadId) {
  const rows = [new ActionRowBuilder().addComponents(
    new TextInputBuilder()
      .setCustomId('reason')
      .setLabel('Reason (sent to the author)')
      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder(action === 'duplicate' ? 'Why is this a duplicate?' : 'Why is this suggestion declined?')
      .setMaxLength(1000)
      .setRequired(true),
  )];
  if (action === 'duplicate') rows.push(new ActionRowBuilder().addComponents(
    new TextInputBuilder()
      .setCustomId('original')
      .setLabel('Original suggestion link')
      .setStyle(TextInputStyle.Short)
      .setPlaceholder('https://discord.com/channels/server/forum/thread')
      .setMaxLength(300)
      .setRequired(true),
  ));
  return new ModalBuilder()
    .setCustomId(`mark:reason:${action}:${threadId}`)
    .setTitle(action === 'duplicate' ? 'Mark as duplicate' : 'Decline this suggestion')
    .addComponents(rows);
}

const dataBuilder = new SlashCommandBuilder().setName('mark').setDescription('Set a suggestion status (staff)');
for (const [name, description] of ACTIONS) {
  dataBuilder.addSubcommand((subcommand) => subcommand.setName(name).setDescription(description));
}
dataBuilder
  .addSubcommand((subcommand) => subcommand.setName('reopen').setDescription('Reopen an archived suggestion and return it to In Progress'))
  .addSubcommand((subcommand) => subcommand.setName('history').setDescription('Show this suggestion status history'));

function alreadyClosed(suggestion, channel) {
  return Boolean(suggestion && TERMINAL_STATUSES.has(suggestion.status)) || Boolean(channel.archived && channel.locked);
}

async function logStatus(guild, channel, user, status, reason = null, extra = '') {
  await sendLog(guild, { embeds: [makeEmbed('info', 'Suggestion status changed', `**Post:** ${channel.name}\n**Status:** ${status}\n**Changed by:** <@${user.id}>${reason ? `\n**Reason:** ${reason}` : ''}${extra ? `\n${extra}` : ''}`)] });
}

function historyEmbed(suggestion, history) {
  const lines = history.slice(-15).map((entry) => {
    const from = entry.from ? ` from **${entry.from}**` : '';
    const by = entry.staffId ? ` by <@${entry.staffId}>` : '';
    const note = entry.note ? ` — ${entry.note}` : '';
    return `<t:${Math.floor(entry.at / 1000)}:f> **${entry.to}**${from}${by}${note}`;
  });
  return makeEmbed('info', 'Suggestion history', `**Current status:** ${suggestion.status}\n\n${lines.join('\n')}`);
}

module.exports = {
  guildOnly: true,
  data: dataBuilder,

  async execute(interaction) {
    if (!hasMarkRole(interaction.member)) return interaction.reply({ content: 'You need an allowed staff role to use /mark.', flags: MessageFlags.Ephemeral });
    if (!interaction.guild || !interaction.channel) return interaction.reply({ content: 'Use /mark inside a server thread.', flags: MessageFlags.Ephemeral });
    const channel = interaction.channel;
    if (!channel.isThread() || !channel.parent || channel.parent.type !== ChannelType.GuildForum) {
      return interaction.reply({ content: 'Use /mark inside a forum thread.', flags: MessageFlags.Ephemeral });
    }

    const action = interaction.options.getSubcommand();
    const suggestion = getSuggestion(interaction.guild.id, channel.id);
    if (action === 'history') {
      if (!suggestion) return interaction.reply({ content: 'No stored history exists for this suggestion.', flags: MessageFlags.Ephemeral });
      return interaction.reply({ embeds: [historyEmbed(suggestion, getSuggestionHistory(interaction.guild.id, channel.id))], flags: MessageFlags.Ephemeral });
    }

    if (action === 'reopen') {
      if (suggestion && !TERMINAL_STATUSES.has(suggestion.status) && !channel.archived && !channel.locked) {
        return interaction.reply({ content: 'This suggestion is already open.', flags: MessageFlags.Ephemeral });
      }
      if (!begin(interaction.guild.id, channel.id)) return interaction.reply({ content: 'Another status change is already being processed for this suggestion.', flags: MessageFlags.Ephemeral });
      try {
        const result = await reopenThread(channel, `Reopened by ${interaction.user.username}`, `This suggestion was reopened by ${interaction.user.username} and is back in progress.`);
        if (!result.unlockedOk || !result.unarchivedOk) return interaction.reply({ content: 'I could not fully reopen this suggestion.', flags: MessageFlags.Ephemeral });
        const updated = suggestion && setSuggestionStatus(interaction.guild.id, channel.id, 'open', interaction.user.id, 'Reopened');
        await notifySuggestionAuthor(interaction.client, updated, channel, 'open', 'The suggestion was reopened and returned to review.');
        await logStatus(interaction.guild, channel, interaction.user, 'In Progress');
        return interaction.reply({ content: 'Suggestion reopened and marked In Progress.', flags: MessageFlags.Ephemeral });
      } finally {
        end(interaction.guild.id, channel.id);
      }
    }

    const actionInfo = ACTIONS.find(([name]) => name === action);
    if (!actionInfo) return interaction.reply({ content: 'Unknown suggestion status.', flags: MessageFlags.Ephemeral });
    if (alreadyClosed(suggestion, channel)) return interaction.reply({ content: `This suggestion is already closed as **${suggestion?.status ?? 'closed'}**. Use **/mark reopen** first.`, flags: MessageFlags.Ephemeral });

    await ensureMarkTags(channel.parent);
    if (action === 'declined' || action === 'duplicate') return interaction.showModal(reasonModal(action, channel.id));
    if (!begin(interaction.guild.id, channel.id)) return interaction.reply({ content: 'Another status change is already being processed for this suggestion.', flags: MessageFlags.Ephemeral });

    try {
      const [, , tagName] = actionInfo;
      const tagged = await applyStatusTag(channel, tagName);
      if (!tagged) return interaction.reply({ content: 'I could not apply that status tag.', flags: MessageFlags.Ephemeral });
      const status = action === 'done' ? 'accepted' : action.replaceAll('-', '_');
      if (action === 'done') {
        const closed = await closeThread(channel, `Marked Done via /mark by ${interaction.user.username}`, `Suggestion marked Done by ${interaction.user.username}; this thread is now locked and archived.`);
        if (!closed.lockedOk || !closed.archivedOk) return interaction.reply({ content: 'The Done tag was applied, but I could not fully archive this suggestion.', flags: MessageFlags.Ephemeral });
      }
      const updated = suggestion && setSuggestionStatus(interaction.guild.id, channel.id, status, interaction.user.id);
      await notifySuggestionAuthor(interaction.client, updated, channel, status);
      await logStatus(interaction.guild, channel, interaction.user, tagName);
      return interaction.reply({ content: action === 'done' ? 'Suggestion marked Done and archived.' : `Suggestion marked **${tagName}**.`, flags: MessageFlags.Ephemeral });
    } finally {
      end(interaction.guild.id, channel.id);
    }
  },
};
