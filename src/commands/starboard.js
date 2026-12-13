const { ChannelType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { starboardConfig, STAR } = require('../starboard');
const { fail, hasPerm, makeEmbed } = require('../utils');

const MANAGE = PermissionFlagsBits.ManageGuild;

const starboard = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName('starboard')
    .setDescription('Repost messages that reach a number of star reactions')
    .setDefaultMemberPermissions(MANAGE)
    .addSubcommand((sub) =>
      sub
        .setName('setup')
        .setDescription('Choose the starboard channel and reaction threshold')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Channel that receives the starred messages')
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(true),
        )
        .addIntegerOption((option) =>
          option.setName('threshold').setDescription('Stars needed to repost (default 3)').setMinValue(1).setMaxValue(25),
        ),
    )
    .addSubcommand((sub) => sub.setName('status').setDescription('Show the current starboard configuration'))
    .addSubcommand((sub) => sub.setName('disable').setDescription('Turn the starboard off')),

  async execute(interaction) {
    if (!hasPerm(interaction, MANAGE)) return fail(interaction, 'You need the Manage Server permission to do this.');

    const sub = interaction.options.getSubcommand();
    const cfg = starboardConfig(interaction.guild.id);

    if (sub === 'setup') {
      const channel = interaction.options.getChannel('channel', true);
      cfg.channelId = channel.id;
      cfg.threshold = interaction.options.getInteger('threshold') ?? cfg.threshold ?? 3;
      require('../storage').save();
      return interaction.reply({
        embeds: [
          makeEmbed('success', 'Starboard configured', `Messages with **${cfg.threshold}** ${STAR} or more are reposted in <#${channel.id}>.`),
        ],
      });
    }

    if (sub === 'disable') {
      cfg.channelId = null;
      require('../storage').save();
      return interaction.reply({ embeds: [makeEmbed('success', 'Starboard disabled', 'No more messages will be reposted.')] });
    }

    if (!cfg.channelId) {
      return interaction.reply({
        embeds: [makeEmbed('info', 'Starboard off', 'Use `/starboard setup` to choose a channel.')],
        flags: MessageFlags.Ephemeral,
      });
    }
    return interaction.reply({
      embeds: [
        makeEmbed(
          'info',
          'Starboard status',
          `**Channel:** <#${cfg.channelId}>\n**Threshold:** ${cfg.threshold} ${STAR}\n**Messages reposted:** ${Object.keys(cfg.posts ?? {}).length}`,
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
  },
};

module.exports = starboard;
