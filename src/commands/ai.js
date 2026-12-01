const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const ai = require('../ai');
const budget = require('../budget');
const config = require('../config');
const store = require('../storage');
const { fail } = require('../utils');

function ownerOrManageGuild(interaction) {
  if (interaction.memberPermissions?.has('Administrator')) return true;
  return String(interaction.user.id) === String(config.owner.id);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ai')
    .setDescription('AI status, model and reasoning-effort controls')
    .addSubcommand((sub) =>
      sub.setName('status').setDescription('Show the current AI model, fallback and budget state'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('model')
        .setDescription('Read or override the AI model used for answers (owner only)')
        .addStringOption((option) =>
          option
            .setName('model')
            .setDescription('Model ID to use, or empty to read the current one')
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('effort')
        .setDescription('Read or override the reasoning effort (low/medium/high) (owner only)')
        .addStringOption((option) =>
          option
            .setName('effort')
            .setDescription('Reasoning effort: low, medium or high')
            .setRequired(false)
            .addChoices(
              { name: 'low', value: 'low' },
              { name: 'medium', value: 'medium' },
              { name: 'high', value: 'high' },
            ),
        ),
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'status') {
      const b = budget.breakerSummary();
      const st = budget.status();
      const now = Date.now();
      const breaker = {
        open: b.open,
        failures: `${b.failures}/${b.threshold}`,
        cooldownLeft: b.open && b.openedAt
          ? Math.max(0, Math.ceil((b.openedAt + b.cooldownMs - now) / 1000)) + 's'
          : '—',
      };
      return interaction.reply({
        embeds: [
          {
            color: 0x5865f2,
            title: 'AI status',
            fields: [
              { name: 'Configured model', value: ai.activeModel(), inline: true },
              { name: 'Provider model (last used)', value: ai.lastModel() ?? 'not used yet', inline: true },
              { name: 'Fallback model', value: config.ai.fallbackModel, inline: true },
              { name: 'Reasoning effort', value: config.ai.reasoningEffort, inline: true },
              { name: 'Circuit breaker', value: `${breaker.open ? 'OPEN' : 'closed'} — ${breaker.failures}`, inline: true },
              { name: 'Breaker cooldown left', value: breaker.cooldownLeft, inline: true },
              { name: 'Tokens today', value: st.tokensToday.toLocaleString('en-US'), inline: true },
              { name: 'Calls today', value: String(st.callsToday), inline: true },
              { name: 'User cooldown', value: `${st.cooldownSeconds}s`, inline: true },
            ],
          },
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (!ownerOrManageGuild(interaction)) {
      return fail(interaction, 'Only the bot owner or a server administrator can change AI settings.');
    }

    if (sub === 'model') {
      const requested = interaction.options.getString('model');
      if (!requested) {
        return interaction.reply({
          content: `Current AI model: **${ai.activeModel()}**\nFallback: **${config.ai.fallbackModel}**`,
          flags: MessageFlags.Ephemeral,
        });
      }
      store.data.settings.aiModel = requested.trim();
      store.save();
      return interaction.reply({
        content: `AI model overridden to **${requested.trim()}**. It takes effect on the next answer and survives restarts.`,
        flags: MessageFlags.Ephemeral,
      });
    }

    if (sub === 'effort') {
      const requested = interaction.options.getString('effort');
      if (!requested) {
        return interaction.reply({
          content: `Current reasoning effort: **${config.ai.reasoningEffort}**`,
          flags: MessageFlags.Ephemeral,
        });
      }
      store.data.settings.aiEffort = requested.trim();
      store.save();
      return interaction.reply({
        content: `Reasoning effort overridden to **${requested.trim()}**. It takes effect on the next answer and survives restarts.`,
        flags: MessageFlags.Ephemeral,
      });
    }

    return fail(interaction, 'Unknown subcommand.');
  },
};
