const { ChannelType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { countingConfig } = require('../counting');
const store = require('../storage');
const { fail, hasPerm, makeEmbed } = require('../utils');

const MANAGE = PermissionFlagsBits.ManageGuild;

const counting = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName('counting')
    .setDescription('Run a counting channel where members count up one number at a time')
    .setDefaultMemberPermissions(MANAGE)
    .addSubcommand((sub) =>
      sub
        .setName('setup')
        .setDescription('Choose the counting channel')
        .addChannelOption((option) =>
          option.setName('channel').setDescription('Channel used for counting').addChannelTypes(ChannelType.GuildText).setRequired(true),
        ),
    )
    .addSubcommand((sub) => sub.setName('reset').setDescription('Restart the count at 0'))
    .addSubcommand((sub) => sub.setName('disable').setDescription('Turn the counting channel off'))
    .addSubcommand((sub) => sub.setName('status').setDescription('Show the current count')),

  async execute(interaction) {
    if (!hasPerm(interaction, MANAGE)) return fail(interaction, 'You need the Manage Server permission to do this.');

    const sub = interaction.options.getSubcommand();
    const cfg = countingConfig(interaction.guild.id);

    if (sub === 'setup') {
      const channel = interaction.options.getChannel('channel', true);
      cfg.channelId = channel.id;
      cfg.count = 0;
      cfg.lastUserId = null;
      store.save();
      return interaction.reply({
        embeds: [makeEmbed('success', 'Counting enabled', `Members now count up in <#${channel.id}>. The next number is **1**.`)],
      });
    }

    if (sub === 'reset') {
      cfg.count = 0;
      cfg.lastUserId = null;
      store.save();
      return interaction.reply({ embeds: [makeEmbed('success', 'Count reset', 'The next number is **1**.')] });
    }

    if (sub === 'disable') {
      cfg.channelId = null;
      cfg.count = 0;
      cfg.lastUserId = null;
      store.save();
      return interaction.reply({ embeds: [makeEmbed('success', 'Counting disabled', 'The counting channel was turned off.')] });
    }

    if (!cfg.channelId) {
      return interaction.reply({ embeds: [makeEmbed('info', 'Counting off', 'Use `/counting setup` to choose a channel.')], flags: MessageFlags.Ephemeral });
    }
    return interaction.reply({
      embeds: [makeEmbed('info', 'Counting status', `**Channel:** <#${cfg.channelId}>\n**Current count:** ${cfg.count}\n**Next number:** ${(cfg.count ?? 0) + 1}`)],
      flags: MessageFlags.Ephemeral,
    });
  },
};

module.exports = counting;
