const { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { voiceMute, voiceKick } = require('../voice-mod');
const { fail, checkTarget, fetchMember, makeEmbed } = require('../utils');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('voice-mod')
    .setDescription('Voice moderation: temporarily mute or kick members from voice channels')
    .setDefaultMemberPermissions(PermissionFlagsBits.MuteMembers)
    .addSubcommand((sub) =>
      sub
        .setName('mute')
        .setDescription('Server-deafen a member for a limited time (temporary voice mute)')
        .addUserOption((option) =>
          option.setName('member').setDescription('Member to mute').setRequired(true),
        )
        .addIntegerOption((option) =>
          option
            .setName('duration')
            .setDescription('Duration in seconds')
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(86400),
        )
        .addStringOption((option) =>
          option.setName('reason').setDescription('Reason for the mute').setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('kick')
        .setDescription('Disconnect a member from their voice channel (voice kick)')
        .addUserOption((option) =>
          option.setName('member').setDescription('Member to kick').setRequired(true),
        )
        .addStringOption((option) =>
          option.setName('reason').setDescription('Reason for the kick').setRequired(false),
        ),
    ),

  guildOnly: true,

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const target = interaction.options.getUser('member', true);
    const reason = interaction.options.getString('reason') ?? 'none';

    const member = await fetchMember(interaction.guild, target.id);
    if (!member) return fail(interaction, 'That user is not a member of this server.');
    if (target.id === interaction.user.id) return fail(interaction, 'You cannot moderate yourself.');

    const blocked = await checkTarget(interaction.guild, interaction.user.id, member).catch(() => null);
    if (blocked) return fail(interaction, blocked);

    if (sub === 'mute') {
      const seconds = interaction.options.getInteger('duration', true);
      const result = await voiceMute(interaction.guild, member, seconds * 1000, reason, interaction.user);
      if (!result.ok) {
        return fail(interaction, `Could not mute ${target.username}: ${result.reason}.`);
      }
      await interaction.reply({
        embeds: [
          makeEmbed(
            'success',
            'Voice mute',
            `${target} has been server-deafened for ${seconds} seconds.\n**Reason:** ${reason}`,
          ),
        ],
      });
      return;
    }

    if (sub === 'kick') {
      const result = await voiceKick(interaction.guild, member, reason, interaction.user);
      if (!result.ok) {
        return fail(interaction, `Could not kick ${target.username}: ${result.reason}.`);
      }
      await interaction.reply({
        embeds: [
          makeEmbed('success', 'Voice kick', `${target} has been disconnected from voice.\n**Reason:** ${reason}`),
        ],
      });
      return;
    }

    return fail(interaction, 'Unknown voice-mod action.');
  },
};
