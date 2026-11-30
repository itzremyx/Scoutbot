const {
  ActionRowBuilder,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { closeThread, applyStatusTag } = require('../suggestionClose');
const { getSuggestion, setSuggestionStatus } = require('../suggestions');
const { makeEmbed, sendLog } = require('../utils');

// /mark is allowed for these staff roles only
const MARK_ROLE_IDS = ['1568020506123173960', '1568020415903834132', '1568034634116243456'];

function hasMarkRole(member) {
  return member.roles.cache.some((r) => MARK_ROLE_IDS.includes(r.id));
}

// Priority tags /mark can apply on a forum thread. Done and Declined also close the thread.
const MARK_TAGS = ['Done', 'In Progress', 'Approved', 'Waiting for Review', 'Declined'];
const MARK_EMOJIS = {
  Done: '✅',
  'In Progress': '🔄',
  Approved: '⭐',
  'Waiting for Review': '⏳',
  Declined: '❌',
};

// Make sure the priority tags exist on the forum, adding the missing ones to the tag list.
// Existing priority tags are kept but their emoji is set so the tag list stays consistent.
async function ensureMarkTags(forum) {
  const existing = new Map(forum.availableTags.map((t) => [t.name.toLowerCase(), t]));
  const tags = [];
  for (const t of forum.availableTags) {
    const emoji = MARK_TAGS.includes(t.name) ? MARK_EMOJIS[t.name] : t.emoji;
    tags.push({ id: t.id, name: t.name, moderated: t.moderated, emoji });
  }
  for (const name of MARK_TAGS) {
    if (!existing.has(name.toLowerCase())) {
      tags.push({ name, moderated: false, emoji: MARK_EMOJIS[name] });
    }
  }
  await forum.setAvailableTags(tags, 'Add /mark priority tags').catch(() => {});
  return new Map(forum.availableTags.map((t) => [t.name.toLowerCase(), t.id]));
}

module.exports = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName('mark')
    .setDescription('Set a priority tag on this thread (staff)')
    .addStringOption((option) =>
      option
        .setName('tag')
        .setDescription('Tag to apply as the priority status')
        .setRequired(true)
        .addChoices(...MARK_TAGS.map((name) => ({ name, value: name }))),
    ),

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

    const tag = interaction.options.getString('tag', true);
    const tags = await ensureMarkTags(channel.parent);
    const tagId = tags.get(tag.toLowerCase());
    if (!tagId) {
      return interaction.reply({ content: 'That tag does not exist on this forum.', flags: MessageFlags.Ephemeral });
    }

    const suggestion = getSuggestion(interaction.guild.id, channel.id);

    // Done closes the thread exactly like the ✅ reaction.
    if (tag === 'Done') {
      await applyStatusTag(channel, 'Done', MARK_EMOJIS.Done);
      await closeThread(
        channel,
        `Accepted via /mark by ${interaction.user.username}`,
        `✅ Suggestion accepted and closed by ${interaction.user}, this thread is now locked and archived.`,
      );
      if (suggestion) setSuggestionStatus(interaction.guild.id, channel.id, 'accepted', interaction.user.id);
      await sendLog(interaction.guild, {
        embeds: [
          makeEmbed(
            'success',
            'Suggestion accepted',
            `**Post:** ${channel.name}\n**Accepted by:** <@${interaction.user.id}>`,
          ),
        ],
      });
      return interaction.reply({ content: 'Suggestion accepted and closed.', flags: MessageFlags.Ephemeral });
    }

    // Declined needs a reason, just like the ❌ reaction: open a modal, then close + DM the author.
    if (tag === 'Declined') {
      const modal = new ModalBuilder()
        .setCustomId(`mark:decline:${channel.id}`)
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

    // Any other tag is just applied as the priority status (replaces the others).
    await channel.setAppliedTags([tagId], 'Priority tag set with /mark').catch((err) => {
      console.error('mark setAppliedTags failed:', err.message);
      return interaction.reply({ content: 'Failed to apply the tag.', flags: MessageFlags.Ephemeral });
    });

    return interaction.reply({ content: `Tag **${tag}** applied.`, flags: MessageFlags.Ephemeral });
  },
};
