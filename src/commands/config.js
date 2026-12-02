const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { fail, hasPerm, makeEmbed } = require('../utils');
const { configShow, formatConfigShow } = require('../config-show');

const configCmd = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('Show the current server configuration')
    .addSubcommand((sub) => sub.setName('show').setDescription('Display the server configuration'))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  async execute(interaction) {
    if (!hasPerm(interaction, PermissionFlagsBits.ManageGuild)) {
      return fail(interaction, 'You need **Manage Server** permission to use this command.');
    }

    const guildId = interaction.guild.id;
    const data = configShow(guildId);
    if (!data) {
      return fail(interaction, 'This server has no configuration stored.');
    }

    const embed = makeEmbed('info', 'Server configuration', formatConfigShow(data));
    return interaction.reply({ embeds: [embed], flags: 64 });
  },
};

module.exports = configCmd;
