const { MessageFlags, SlashCommandBuilder } = require('discord.js');
const statusboard = require('../statusboard');
const { makeEmbed } = require('../utils');

const DOTS = { up: '\u{1F7E2}', degraded: '\u{1F7E0}', down: '\u{1F534}' };
const LABELS = { up: 'Online', degraded: 'Degraded (known bugs)', down: 'Down' };

module.exports = {
  ownerOnly: true,
  data: new SlashCommandBuilder()
    .setName('statusboard')
    .setDescription('Owner tools for the live status board')
    .addSubcommand((sub) => sub
      .setName('check')
      .setDescription('Probe every service now and repaint the channels immediately')),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const results = await statusboard.checkNow();
    if (!results.length) {
      return interaction.editReply({ embeds: [makeEmbed('warn', 'Status board', 'No service is configured or the board is disabled in config.json.')] });
    }

    const embed = makeEmbed('info', 'Status board check', 'Each service was probed once and the channels were updated immediately.');
    for (const result of results) {
      const dot = DOTS[result.status] || '\u26AA';
      const lines = [LABELS[result.status] || result.status];
      if (result.url) lines.push(result.url);
      if (result.detail) lines.push(result.detail);
      embed.addFields({ name: `${dot} ${result.label}`, value: lines.join('\n'), inline: false });
    }
    return interaction.editReply({ embeds: [embed] });
  },
};
