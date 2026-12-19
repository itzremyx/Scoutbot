const { SlashCommandBuilder } = require('discord.js');
const statusboard = require('../statusboard');
const health = require('../health');
const { makeEmbed } = require('../utils');

const DOTS = { up: '\u{1F7E2}', degraded: '\u{1F7E0}', down: '\u{1F534}', unknown: '\u26AA' };
const LABELS = {
  up: 'Online',
  degraded: 'Up, but with known bugs',
  down: 'Down',
  unknown: 'Not checked yet',
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('Show the live status of the ScoutCode services'),

  async execute(interaction) {
    const services = statusboard.snapshot();
    const embed = makeEmbed('info', 'Service status', services.length ? 'Live status from the status board.' : 'No services are configured on the status board.');

    for (const service of services) {
      const dot = DOTS[service.status] || DOTS.unknown;
      const lines = [LABELS[service.status] || LABELS.unknown];
      if (service.url) lines.push(service.url);
      embed.addFields({ name: `${dot} ${service.label}`, value: lines.join('\n'), inline: false });
    }

    const alerts = health.status().lastAlerts || [];
    if (alerts.length) {
      const list = alerts.slice(0, 5).map((alert) => `\`${alert.key}\` <t:${Math.floor(alert.at / 1000)}:R>`);
      embed.addFields({ name: 'Recent health alerts', value: list.join('\n'), inline: false });
    }

    return interaction.reply({ embeds: [embed] });
  },
};
