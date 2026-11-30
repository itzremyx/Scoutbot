const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Events,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { getSuggestion, setSuggestionStatus } = require('./suggestions');
const { makeEmbed, sendLog } = require('./utils');

// Staff roles allowed to close a suggestion thread with a reaction.
const STAFF_ROLE_IDS = ['1568020506123173960', '1568020415903834132', '1568034634116243456'];
const ACCEPT_EMOJI = '✅';
const DECLINE_EMOJI = '❌';
const REASON_BUTTON = 'suggestion:close:reason:';
const REASON_MODAL = 'suggestion:close:modal:';

function isStaff(member) {
  return Boolean(member && STAFF_ROLE_IDS.some((id) => member.roles.cache.has(id)));
}

// Closing a thread means locking it (no new messages) and archiving it (removed from the open
// list, shows a "Closed" badge). discord.js has no `setClosed` — archiving IS closing. We also
// apply the forum's "Closed" tag when one exists so the post visibly says Closed, not just open.
// Errors are surfaced instead of swallowed so a "doesn't close" failure is visible.
async function closeThread(thread, reason, summary) {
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
  } catch (err) {
    console.error('Thread archive failed:', err.message);
  }

  const status = summary && lockedOk && archivedOk ? summary : `⚠️ Could not fully close this thread.\nLocked: ${lockedOk ? '✅' : '❌'}\nArchived: ${archivedOk ? '✅' : '❌'}\nIf archiving failed, give the bot the **Manage Threads** permission in this forum channel.`;
  if (summary || !lockedOk || !archivedOk) {
    await thread.send({ content: status, allowedMentions: { parse: [] } }).catch(() => {});
  }

  // Apply the forum "Closed" tag if available (only forum threads have tags).
  if (thread.parent && thread.parent.isTextBased && thread.parent.availableTags) {
    const closedTag = thread.parent.availableTags.find((tag) => tag.name.toLowerCase() === 'closed');
    if (closedTag) {
      try {
        await thread.setAppliedTags([closedTag.id]).catch((err) => console.error('Thread tag failed:', err.message));
      } catch (err) {
        console.error('Thread tag failed:', err.message);
      }
    }
  }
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
  const suggestion = getSuggestion(interaction.guild.id, threadId);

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

function register(client) {
  client.on(Events.MessageReactionAdd, async (reaction, user) => {
    try {
      if (user.bot) return;
      // Votes on the starter message are 👍/👎; only the two closing emoji act here.
      if (reaction.emoji.name !== ACCEPT_EMOJI && reaction.emoji.name !== DECLINE_EMOJI) return;

      const channel = reaction.message.channel;
      if (!channel?.isThread?.()) return;
      const guild = reaction.message.guild;
      if (!guild) return;

      const member = await guild.members.fetch(user.id).catch(() => null);
      if (!isStaff(member)) return;

      // Any thread can be closed by staff with a reaction; /suggest threads are also tracked
      // in the suggestion store, others are simply locked + archived.
      const suggestion = getSuggestion(guild.id, channel.id);

      if (reaction.emoji.name === ACCEPT_EMOJI) {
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
    } catch (err) {
      console.error('Suggestion button handler failed:', err.message);
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({ content: 'Something went wrong.', flags: MessageFlags.Ephemeral }).catch(() => {});
      }
    }
  });
}

module.exports = { register, isStaff, STAFF_ROLE_IDS };
