const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Events,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { getSuggestion, setSuggestionStatus } = require('./suggestions');
const { makeEmbed, sendLog } = require('./utils');
const { applyStatusTag } = require('./suggestionTags');
const { allowedRoleIds, hasMarkRole } = require('./suggestionPermissions');
const { begin, end } = require('./suggestionActions');
const { notifySuggestionAuthor } = require('./suggestionNotifications');

const STAFF_ROLE_IDS = ['1568020506123173960', '1568020415903834132', '1568034634116243456'];
const ACCEPT_EMOJI = '\u2705';
const DECLINE_EMOJI = '\u274c';
const REASON_BUTTON = 'suggestion:close:reason:';
const REASON_MODAL = 'suggestion:close:modal:';
const TERMINAL_STATUSES = new Set(['accepted', 'done', 'declined', 'duplicate']);

function isStaff(member) {
  if (!member) return false;
  if (allowedRoleIds().some((id) => member.roles.cache.has(id))) return true;
  return member.permissions?.has?.(PermissionFlagsBits.ManageThreads) ?? false;
}

async function closeThread(thread, reason, summary) {
  if (summary) await thread.send({ content: summary, allowedMentions: { parse: [] } }).catch(() => {});
  let lockedOk = false;
  let archivedOk = false;
  try {
    await thread.setLocked(true, reason);
    lockedOk = true;
  } catch (err) {
    console.error('Thread lock failed:', err.message);
  }
  try {
    await thread.setArchived(true, reason);
    archivedOk = true;
    await thread.fetch().catch(() => {});
    if (!thread.archived) archivedOk = false;
  } catch (err) {
    console.error('Thread archive failed:', err.message);
    await thread.send({ content: `Archiving this thread failed. Discord error: ${err.message}`, allowedMentions: { parse: [] } }).catch(() => {});
  }
  if (!lockedOk || !archivedOk) {
    await thread.send({ content: `Could not fully close this thread.\nLocked: ${lockedOk ? '\u2705' : '\u274c'}\nArchived: ${archivedOk ? '\u2705' : '\u274c'}`, allowedMentions: { parse: [] } }).catch(() => {});
  }
  await thread.reactions.removeAll().catch((err) => console.error('Thread reaction clear failed:', err.message));
  return { lockedOk, archivedOk };
}

async function reopenThread(thread, reason, summary) {
  let unlockedOk = false;
  let unarchivedOk = false;
  try {
    await thread.setLocked(false, reason);
    unlockedOk = true;
  } catch (err) {
    console.error('Thread unlock failed:', err.message);
  }
  try {
    await thread.setArchived(false, reason);
    unarchivedOk = true;
  } catch (err) {
    console.error('Thread unarchive failed:', err.message);
  }
  if (unlockedOk && unarchivedOk) {
    await applyStatusTag(thread, 'In Progress');
    if (summary) await thread.send({ content: summary, allowedMentions: { parse: [] } }).catch(() => {});
  }
  return { unlockedOk, unarchivedOk };
}

function reasonRow(threadId, promptMessageId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${REASON_BUTTON}${threadId}:${promptMessageId}`)
      .setLabel('Specify reason')
      .setEmoji(DECLINE_EMOJI)
      .setStyle(ButtonStyle.Danger),
  );
}

async function declineWithReason(interaction, threadId) {
  const thread = await interaction.guild.channels.fetch(threadId).catch(() => null);
  if (!thread || !thread.isThread()) return interaction.reply({ content: 'That suggestion thread no longer exists.', flags: MessageFlags.Ephemeral });
  const reason = interaction.fields.getTextInputValue('reason').trim();
  if (!reason) return interaction.reply({ content: 'A reason is required.', flags: MessageFlags.Ephemeral });
  const suggestion = getSuggestion(interaction.guild.id, threadId);
  if (suggestion && TERMINAL_STATUSES.has(suggestion.status)) return interaction.reply({ content: 'This suggestion is already closed. Use `/mark reopen` first.', flags: MessageFlags.Ephemeral });

  await applyStatusTag(thread, 'Declined');
  const closed = await closeThread(thread, `Declined by ${interaction.user.username}: ${reason}`, `Suggestion declined and closed by ${interaction.user.username}.\nReason: ${reason}`);
  if (!closed.lockedOk || !closed.archivedOk) return interaction.reply({ content: 'The Declined tag was applied, but I could not fully archive this suggestion.', flags: MessageFlags.Ephemeral });
  const updated = suggestion && setSuggestionStatus(interaction.guild.id, threadId, 'declined', interaction.user.id, reason);
  await notifySuggestionAuthor(interaction.client, updated, thread, 'declined', reason);
  await sendLog(interaction.guild, { embeds: [makeEmbed('warn', 'Suggestion declined', `**Post:** ${thread.name}\n**Declined by:** <@${interaction.user.id}>\n**Reason:** ${reason}`)] });
  return interaction.reply({ content: 'Suggestion closed and the author was notified.', flags: MessageFlags.Ephemeral });
}

async function duplicateWithReason(interaction, threadId) {
  const thread = await interaction.guild.channels.fetch(threadId).catch(() => null);
  if (!thread || !thread.isThread()) return interaction.reply({ content: 'That suggestion thread no longer exists.', flags: MessageFlags.Ephemeral });
  const reason = interaction.fields.getTextInputValue('reason').trim();
  const originalLink = interaction.fields.getTextInputValue('original').trim();
  if (!reason) return interaction.reply({ content: 'A reason is required.', flags: MessageFlags.Ephemeral });
  try {
    const url = new URL(originalLink);
    if (url.protocol !== 'https:' || url.hostname !== 'discord.com' || !url.pathname.startsWith(`/channels/${interaction.guild.id}/`)) throw new Error('invalid link');
  } catch {
    return interaction.reply({ content: 'Please provide a valid Discord link to the original suggestion.', flags: MessageFlags.Ephemeral });
  }
  const suggestion = getSuggestion(interaction.guild.id, threadId);
  if (suggestion && TERMINAL_STATUSES.has(suggestion.status)) return interaction.reply({ content: 'This suggestion is already closed. Use `/mark reopen` first.', flags: MessageFlags.Ephemeral });

  await applyStatusTag(thread, 'Duplicate');
  const closed = await closeThread(thread, `Duplicate by ${interaction.user.username}: ${reason}`, `Suggestion marked as a duplicate by ${interaction.user.username}; this thread is now an old post.\nReason: ${reason}`);
  if (!closed.lockedOk || !closed.archivedOk) return interaction.reply({ content: 'The Duplicate tag was applied, but I could not fully archive this suggestion.', flags: MessageFlags.Ephemeral });
  const updated = suggestion && setSuggestionStatus(interaction.guild.id, threadId, 'duplicate', interaction.user.id, reason, { duplicateOf: originalLink });
  await notifySuggestionAuthor(interaction.client, updated, thread, 'duplicate', reason, `**Original suggestion:** ${originalLink}`);
  await sendLog(interaction.guild, { embeds: [makeEmbed('warn', 'Suggestion marked duplicate', `**Post:** ${thread.name}\n**Marked by:** <@${interaction.user.id}>\n**Reason:** ${reason}\n**Original:** ${originalLink}`)] });
  return interaction.reply({ content: 'Suggestion marked duplicate, archived, and the author was notified.', flags: MessageFlags.Ephemeral });
}

function register(client) {
  client.on(Events.MessageReactionAdd, async (reaction, user) => {
    try {
      if (user.bot) return;
      if (reaction.partial) await reaction.fetch().catch(() => {});
      if (reaction.message?.partial) await reaction.message.fetch().catch(() => {});
      const emoji = reaction.emoji.name;
      if (emoji !== ACCEPT_EMOJI && emoji !== DECLINE_EMOJI) return;
      const channel = reaction.message?.channel ?? (await client.channels.fetch(reaction.message?.channelId).catch(() => null));
      if (!channel?.isThread?.()) return;
      const guild = channel.guild ?? client.guilds.cache.get(channel.guildId);
      if (!guild) return;
      const member = await guild.members.fetch(user.id).catch(() => null);
      if (!isStaff(member)) return;
      const suggestion = getSuggestion(guild.id, channel.id);
      if ((suggestion && TERMINAL_STATUSES.has(suggestion.status)) || (channel.archived && channel.locked)) {
        await channel.send({ content: 'This suggestion is already closed. Use `/mark reopen` first.', allowedMentions: { parse: [] } }).catch(() => {});
        return;
      }
      if (emoji === ACCEPT_EMOJI) {
        if (!begin(guild.id, channel.id)) return;
        try {
          await applyStatusTag(channel, 'Done');
          const closed = await closeThread(channel, `Accepted by ${user.username}`, `Suggestion accepted and closed by ${user.username}; this thread is now locked and archived.`);
          if (!closed.lockedOk || !closed.archivedOk) return;
          const updated = suggestion && setSuggestionStatus(guild.id, channel.id, 'accepted', user.id);
          await notifySuggestionAuthor(client, updated, channel, 'accepted');
          await sendLog(guild, { embeds: [makeEmbed('success', 'Suggestion accepted', `**Post:** ${channel.name}\n**Accepted by:** <@${user.id}>`)] });
        } finally {
          end(guild.id, channel.id);
        }
        return;
      }
      const prompt = await channel.send({ content: `<@${user.id}> — add the reason for declining this suggestion to close it.`, components: [reasonRow(channel.id, 'x')], allowedMentions: { parse: [] } }).catch(() => null);
      if (prompt) await prompt.edit({ components: [reasonRow(channel.id, prompt.id)] }).catch(() => {});
    } catch (err) {
      console.error('Suggestion reaction handler failed:', err.message);
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (interaction.isButton() && interaction.customId.startsWith(REASON_BUTTON)) {
        if (!isStaff(interaction.member)) return interaction.reply({ content: 'You need a staff role to decline a suggestion.', flags: MessageFlags.Ephemeral });
        const [, , , threadId, promptId] = interaction.customId.split(':');
        const modal = new ModalBuilder().setCustomId(`${REASON_MODAL}${threadId}:${promptId ?? 'x'}`).setTitle('Decline this suggestion').addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason').setLabel('Reason (sent to the author)').setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true)),
        );
        return interaction.showModal(modal);
      }

      if (interaction.isModalSubmit() && interaction.customId.startsWith(REASON_MODAL)) {
        if (!isStaff(interaction.member)) return interaction.reply({ content: 'You need a staff role to decline a suggestion.', flags: MessageFlags.Ephemeral });
        const [, , , threadId, promptId] = interaction.customId.split(':');
        if (!begin(interaction.guild.id, threadId)) return interaction.reply({ content: 'Another status change is already being processed for this suggestion.', flags: MessageFlags.Ephemeral });
        try {
          await declineWithReason(interaction, threadId);
        } finally {
          end(interaction.guild.id, threadId);
        }
        if (promptId && promptId !== 'x') {
          const thread = await interaction.guild.channels.fetch(threadId).catch(() => null);
          await thread?.messages?.fetch(promptId).then((message) => message.delete()).catch(() => {});
        }
        return;
      }

      if (interaction.isModalSubmit() && interaction.customId.startsWith('mark:reason:')) {
        if (!hasMarkRole(interaction.member)) return interaction.reply({ content: 'You need an allowed staff role to use /mark.', flags: MessageFlags.Ephemeral });
        const [, , action, threadId] = interaction.customId.split(':');
        if (!begin(interaction.guild.id, threadId)) return interaction.reply({ content: 'Another status change is already being processed for this suggestion.', flags: MessageFlags.Ephemeral });
        try {
          if (action === 'duplicate') return await duplicateWithReason(interaction, threadId);
          if (action === 'declined') return await declineWithReason(interaction, threadId);
        } finally {
          end(interaction.guild.id, threadId);
        }
      }
    } catch (err) {
      console.error('Suggestion interaction handler failed:', err.message);
      if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: 'Something went wrong.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  });
}

module.exports = { register, isStaff, STAFF_ROLE_IDS, closeThread, reopenThread };
