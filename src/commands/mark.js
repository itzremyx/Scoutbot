const { ChannelType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');

// Priority tags staff can apply to a forum thread with /mark. The chosen tag replaces the others
// so it is the visible priority status of the post.
const MARK_TAGS = ['Done', 'In Progress', 'Approved', 'Waiting for Review'];
const MARK_EMOJIS = {
  Done: '✅',
  'In Progress': '🔄',
  Approved: '⭐',
  'Waiting for Review': '⏳',
};

// Make sure the four priority tags exist on the forum, adding the missing ones to the tag list.
async function ensureMarkTags(forum) {
  const existing = new Map(forum.availableTags.map((t) => [t.name.toLowerCase(), t]));
  const tags = [...existing.values()];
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
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addStringOption((option) =>
      option
        .setName('tag')
        .setDescription('Tag to apply as the priority status')
        .setRequired(true)
        .addChoices(...MARK_TAGS.map((name) => ({ name, value: name }))),
    ),

  async execute(interaction) {
    if (!interaction.guild || !interaction.channel) {
      return interaction.reply({ content: 'Use /mark inside a server thread.', flags: MessageFlags.Ephemeral });
    }

    const channel = interaction.channel;
    if (!channel.isThread() || !channel.parent || channel.parent.type !== ChannelType.GuildForum) {
      return interaction.reply({ content: 'Use /mark inside a forum thread.', flags: MessageFlags.Ephemeral });
    }

    const tags = await ensureMarkTags(channel.parent);
    const tagId = tags.get(interaction.options.getString('tag', true).toLowerCase());
    if (!tagId) {
      return interaction.reply({ content: 'That tag does not exist on this forum.', flags: MessageFlags.Ephemeral });
    }

    // The /mark tag is the priority status: replace the other tags with it.
    await channel.setAppliedTags([tagId], 'Priority tag set with /mark').catch((err) => {
      console.error('mark setAppliedTags failed:', err.message);
      return interaction.reply({ content: 'Failed to apply the tag.', flags: MessageFlags.Ephemeral });
    });

    return interaction.reply({ content: `Tag **${interaction.options.getString('tag', true)}** applied.`, flags: MessageFlags.Ephemeral });
  },
};
