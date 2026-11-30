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
const { applyStatusTag: applySyncedStatusTag } = require('./suggestionTags');
const { hasMarkRole } = require('./suggestionPermissions');

// Staff roles allowed to close a suggestion thread with a reaction.
const STAFF_ROLE_IDS = ['1568020506123173960', '1568020415903834132', '1568034634116243456'];
const ACCEPT_EMOJI = '✅';
const DECLINE_EMOJI = '❌';
const REASON_BUTTON = 'suggestion:close:reason:';
const REASON_MODAL = 'suggestion:close:modal:';

const MARK_EMOJIS = { Done: '✅', Declined: '❌' };

function isStaff(member) {
  if (!member) return false;
  if (STAFF_ROLE_IDS.some((id) => member.roles.cache.has(id))) return true;
  // Server admins and whoever holds Manage Threads can always close, so the bot does not stay
  // silent for an owner whose account has no explicit staff role.
  return member.permissions?.has?.(PermissionFlagsBits.ManageThreads) ?? false;
}

// Closing a thread means locking it (no new messages) and archiving it (removed from the open
// list, shows a "Closed" badge). discord.js has no `setClosed` — archiving IS closing. We also
// apply the forum's "Closed" tag when one exists so the post visibly says Closed, not just open.
// Errors are surfaced instead of swallowed so a "doesn't close" failure is visible.
// Apply a status tag to the thread, creating it on the forum when it does not exist yet.
// Must run BEFORE locking/archiving, since a closed thread can no longer be edited.
// The tag replaces any others so it is the thread's visible priority status.
async function applyStatusTag(thread, tagName, tagEmoji) {
  try {
    const forum = thread.parent;
    if (!forum?.availableTags) return;

    let tag = forum.availableTags.find((t) => t.name.toLowerCase() === tagName.toLowerCase());
    if (!tag) {
      await forum
        .setAvailableTags([...forum.availableTags, { name: tagName, moderated: false, emoji: tagEmoji }], `Add ${tagName} status tag`)
        .catch(() => {});
      tag = (await forum.fetch()).availableTags.find((t) => t.name.toLowerCase() === tagName.toLowerCase());
      if (!tag) return;
    }

    await thread.setAppliedTags([tag.id], `${tagName} status tag`).catch((err) => {
      console.error('Thread tag failed:', err.message);
    });
  } catch (err) {
    console.error('applyStatusTag failed:', err.message);
  }
}

async function closeThread(thread, reason, summary) {
  // The confirmation must be posted BEFORE archiving: an archived thread no longer accepts messages.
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
    // Discord sometimes reports success without actually archiving; confirm the state.
    await thread.fetch().catch(() => {});
    if (!thread.archived) archivedOk = false;
  } catch (err) {
    console.error('Thread archive failed:', err);
    await thread
      .send({
        content: `❌ Archiving this thread failed.\n${err.code ? `Discord error \`${err.code}\`` : ''} ${err.message}`,
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }

  if (!lockedOk || !archivedOk) {
    await thread
      .send({
        content: `⚠️ Could not fully close this thread.\nLocked: ${lockedOk ? '✅' : '❌'}\nArchived: ${archivedOk ? '✅' : '❌'}`,
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }

  // Clear reactions so no one can re-open or vote on a closed thread.
  await thread.reactions.removeAll().catch((err) => console.error('Thread reaction clear failed:', err.message));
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
    await applySyncedStatusTag(thread, 'In Progress');
    if (summary) await thread.send({ content: summary, allowedMentions: { parse: [] } }).catch(() => {});
  }
  return { unlockedOk, unarchivedOk };
}

// The reason pop-up is opened from a button the bot posts in the thread, because a reaction
// produces no interaction of its own to answer with a modal.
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
  if (!thread || !thread.isThread()) {
    return interaction.reply({ content: 'That suggestion thread no longer exists.', flags: MessageFlags.Ephemeral });
  }

  const reason = interaction.fields.getTextInputValue('reason').trim();
  if (!reason) {
    return interaction.reply({ content: 'A reason is required.', flags: MessageFlags.Ephemeral });
  }
  const suggestion = getSuggestion(interaction.guild.id, threadId);

  await applyStatusTag(thread, 'Declined', MARK_EMOJIS.Declined);
  await closeThread(
    thread,
    `Declined by ${interaction.user.username}: ${reason}`,
    `❌ Suggestion declined and closed by ${interaction.user.username}.\nReason: ${reason}`,
  );
  setSuggestionStatus(interaction.guild.id, threadId, 'declined', interaction.user.id, reason);

  await sendLog(interaction.guild, {
    embeds: [
      makeEmbed(
        'warn',
        'Suggestion declined',
        `**Post:** ${thread.name}\n**Declined by:** <@${interaction.user.id}>\n**Reason:** ${reason}`,
      ),
    ],
  });

  // Tell the author why, by DM, as asked. A closed DM is not an error worth reporting.
  if (suggestion?.authorId) {
    const author = await interaction.client.users.fetch(suggestion.authorId).catch(() => null);
    await author
      ?.send({
        embeds: [
          makeEmbed(
            'error',
            'Your suggestion was not accepted',
            `**Suggestion:** ${suggestion.title ?? thread.name}\n**Reason:** ${reason}`,
          ),
        ],
      })
      .catch(() => {});
  }

  return interaction.reply({
    content: 'Suggestion closed and the author was notified.',
    flags: MessageFlags.Ephemeral,
  });
}

async function duplicateWithReason(interaction, threadId) {
  const thread = await interaction.guild.channels.fetch(threadId).catch(() => null);
  if (!thread || !thread.isThread()) {
    return interaction.reply({ content: 'That suggestion thread no longer exists.', flags: MessageFlags.Ephemeral });
  }

  const reason = interaction.fields.getTextInputValue('reason').trim();
  if (!reason) {
    return interaction.reply({ content: 'A reason is required.', flags: MessageFlags.Ephemeral });
  }
  const suggestion = getSuggestion(interaction.guild.id, threadId);

  await applyStatusTag(thread, 'Duplicate', '\ud83d\udd01');
  await closeThread(
    thread,
    `Duplicate by ${interaction.user.username}: ${reason}`,
    `Suggestion marked as a duplicate by ${interaction.user.username}; this thread is now an old post.\nReason: ${reason}`,
  );
  if (suggestion) setSuggestionStatus(interaction.guild.id, threadId, 'duplicate', interaction.user.id, reason);

  await sendLog(interaction.guild, {
    embeds: [
      makeEmbed(
        'warn',
        'Suggestion marked duplicate',
        `**Post:** ${thread.name}\n**Marked by:** <@${interaction.user.id}>\n**Reason:** ${reason}`,
      ),
    ],
  });

  if (suggestion?.authorId) {
    const author = await interaction.client.users.fetch(suggestion.authorId).catch(() => null);
    await author?.send({
      embeds: [makeEmbed('warn', 'Your suggestion is a duplicate', `**Suggestion:** ${suggestion.title ?? thread.name}\n**Reason:** ${reason}`)],
    }).catch(() => {});
  }

  return interaction.reply({ content: 'Suggestion marked duplicate, archived, and the author was notified.', flags: MessageFlags.Ephemeral });
}

function register(client) {
  client.on(Events.MessageReactionAdd, async (reaction, user) => {
    try {
      if (user.bot) return;

      // Partials: after a restart the reacted message/thread is not cached, so everything below
      // (channel, guild, emoji) can be null/partial. Resolve them before any check.
      if (reaction.partial) await reaction.fetch().catch(() => {});
      if (reaction.message?.partial) await reaction.message.fetch().catch(() => {});
      if (!reaction.message?.channel && reaction.message?.channelId) {
        await reaction.message.fetch().catch(() => {});
      }

      // Votes on the starter message are 👍/👎; only the two closing emoji act here.
      if (reaction.emoji.name !== ACCEPT_EMOJI && reaction.emoji.name !== DECLINE_EMOJI) return;

      const channel = reaction.message?.channel ?? (await client.channels.fetch(reaction.message?.channelId).catch(() => null));
      if (!channel?.isThread?.()) return;
      const guild = channel.guild ?? reaction.message?.guild ?? client.guilds.cache.get(channel.guildId);
      if (!guild) return;

      const member = await guild.members.fetch(user.id).catch(() => null);
      if (!isStaff(member)) {
        await channel
          .send({
            content: `<@${user.id}> — you need a staff role to close suggestions.`,
            allowedMentions: { parse: [] },
          })
          .catch(() => {});
        return;
      }

      // Any thread can be closed by staff with a reaction; /suggest threads are also tracked
      // in the suggestion store, others are simply locked + archived.
      const suggestion = getSuggestion(guild.id, channel.id);

      if (reaction.emoji.name === ACCEPT_EMOJI) {
        await applyStatusTag(channel, 'Done', MARK_EMOJIS.Done);
        await closeThread(
          channel,
          `Accepted by ${user.username}`,
          `✅ Suggestion accepted and closed by ${user}, this thread is now locked and archived.`,
        );
        if (suggestion) setSuggestionStatus(guild.id, channel.id, 'accepted', user.id);
        await sendLog(guild, {
          embeds: [
            makeEmbed(
              'success',
              'Suggestion accepted',
              `**Post:** ${channel.name}\n**Accepted by:** <@${user.id}>`,
            ),
          ],
        });
        return;
      }

      // Declining needs a reason, so ask for one with a modal.
      const prompt = await channel
        .send({
          content: `<@${user.id}> — add the reason for declining this suggestion to close it.`,
          components: [reasonRow(channel.id, 'x')],
          allowedMentions: { parse: [] },
        })
        .catch(() => null);
      if (prompt) {
        await prompt.edit({ components: [reasonRow(channel.id, prompt.id)] }).catch(() => {});
      }
    } catch (err) {
      console.error('Suggestion reaction handler failed:', err.message);
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (interaction.isButton() && interaction.customId.startsWith(REASON_BUTTON)) {
        if (!isStaff(interaction.member)) {
          return interaction.reply({
            content: 'You need a staff role to decline a suggestion.',
            flags: MessageFlags.Ephemeral,
          });
        }

        const [, , , threadId, promptId] = interaction.customId.split(':');
        const modal = new ModalBuilder()
          .setCustomId(`${REASON_MODAL}${threadId}:${promptId ?? 'x'}`)
          .setTitle('Decline this suggestion')
          .addComponents(
            new ActionRowBuilder().addComponents(
              new TextInputBuilder()
                .setCustomId('reason')
                .setLabel('Reason (sent to the author)')
                .setStyle(TextInputStyle.Paragraph)
                .setPlaceholder('Why is this suggestion not accepted?')
                .setMaxLength(1000)
                .setRequired(true),
            ),
          );
        return interaction.showModal(modal);
      }

      if (interaction.isModalSubmit() && interaction.customId.startsWith(REASON_MODAL)) {
        if (!isStaff(interaction.member)) {
          return interaction.reply({
            content: 'You need a staff role to decline a suggestion.',
            flags: MessageFlags.Ephemeral,
          });
        }

        const [, , , threadId, promptId] = interaction.customId.split(':');
        await declineWithReason(interaction, threadId);

        // Drop the "specify reason" prompt now that the answer is in.
        if (promptId && promptId !== 'x') {
          const thread = await interaction.guild.channels.fetch(threadId).catch(() => null);
          await thread?.messages?.fetch(promptId).then((m) => m.delete()).catch(() => {});
        }
      }

      // /mark Declined submits here: customId = mark:decline:<threadId>
      if (interaction.isModalSubmit() && interaction.customId.startsWith('mark:decline:')) {
        if (!isStaff(interaction.member)) {
          return interaction.reply({ content: 'You need a staff role to decline a suggestion.', flags: MessageFlags.Ephemeral });
        }
        const [, , threadId] = interaction.customId.split(':');
        await declineWithReason(interaction, threadId);
      }

      if (interaction.isModalSubmit() && interaction.customId.startsWith('mark:reason:')) {
        if (!hasMarkRole(interaction.member)) {
          return interaction.reply({ content: 'You need an allowed staff role to use /mark.', flags: MessageFlags.Ephemeral });
        }
        const [, , action, threadId] = interaction.customId.split(':');
        if (action === 'duplicate') return duplicateWithReason(interaction, threadId);
        if (action === 'declined') return declineWithReason(interaction, threadId);
      }
    } catch (err) {
      console.error('Suggestion button handler failed:', err.message);
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({ content: 'Something went wrong.', flags: MessageFlags.Ephemeral }).catch(() => {});
      }
    }
  });
}

module.exports = { register, isStaff, STAFF_ROLE_IDS, closeThread, reopenThread, applyStatusTag };
