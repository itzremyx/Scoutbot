const { SlashCommandBuilder, MessageFlags, ButtonBuilder, ActionRowBuilder, ButtonStyle } = require('discord.js');
const ai = require('../ai');
const budget = require('../budget');
const config = require('../config');
const store = require('../storage');
const { fail } = require('../utils');

const MODELS_URL = config.ai.baseUrl + '/models';

function perUserMessageLimit() {
  const saved = store.data.settings.aiMessageLimit;
  if (saved !== undefined && saved !== null) return Number(saved);
  return config.ai.messagePerUserDailyLimit;
}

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
    )
    .addSubcommand((sub) =>
      sub
        .setName('limit')
        .setDescription('Read or set the per-user daily AI message limit (admin only)')
        .addIntegerOption((option) =>
          option
            .setName('limit')
            .setDescription('Messages per user per day (0 = unlimited)')
            .setRequired(false)
            .addChoices(
              { name: 'unlimited', value: 0 },
              { name: '10 / day', value: 10 },
              { name: '30 / day', value: 30 },
              { name: '50 / day', value: 50 },
              { name: '100 / day', value: 100 },
            ),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('models')
        .setDescription('List the AI models available on scoutcode.dev'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('reset')
        .setDescription('Clear the AI conversation history in this channel (or this DM)'),
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'status') {
      const b = budget.breakerSummary();
      const st = budget.status(interaction.user.id);
      const now = Date.now();
      const breaker = {
        open: b.open,
        failures: `${b.failures}/${b.threshold}`,
        cooldownLeft: b.open && b.openedAt
          ? Math.max(0, Math.ceil((b.openedAt + b.cooldownMs - now) / 1000)) + 's'
          : '—',
      };
      const messagesLeft = st.userMessagesLeft ?? Infinity;
      const messagesUsed = st.userMessageCallsToday ?? 0;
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
              { name: 'Your messages today', value: `${messagesUsed}${messagesLeft === Infinity ? '/∞' : '/' + messagesLeft}`, inline: true },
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

    if (sub === 'limit') {
      const requested = interaction.options.getInteger('limit');
      if (requested === null || requested === undefined) {
        return interaction.reply({
          content: `Per-user daily AI message limit: **${perUserMessageLimit()}**\nSet to 0 to disable the limit.`,
          flags: MessageFlags.Ephemeral,
        });
      }
      store.data.settings.aiMessageLimit = requested;
      store.save();
      return interaction.reply({
        content: `Per-user daily AI message limit set to **${requested}**. It takes effect immediately (0 = unlimited).`,
        flags: MessageFlags.Ephemeral,
      });
    }

    if (sub === 'models') {
      let models;
      try {
        const res = await fetch(MODELS_URL, {
          headers: config.ai.apiKey ? { Authorization: `Bearer ${config.ai.apiKey}` } : {},
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        models = Array.isArray(data.data) ? data.data : Array.isArray(data) ? data : [];
      } catch (err) {
        return fail(interaction, `Could not fetch models from scoutcode.dev: ${err.message}`);
      }
      if (!models.length) {
        return interaction.reply({ content: 'No models returned by scoutcode.dev.', flags: MessageFlags.Ephemeral });
      }
      const lines = models.map((m) => {
        const id = m.id || m.name || m;
        const ownedBy = m.owned_by ? ` (by ${m.owned_by})` : '';
        const active = id === ai.activeModel() ? ' — active' : '';
        return `• **${id}**${ownedBy}${active}`;
      }).join('\n');
      return interaction.reply({
        content: `Available models on scoutcode.dev:\n${lines}`,
        flags: MessageFlags.Ephemeral,
      });
    }

    if (sub === 'reset') {
      const channelId = interaction.channelId;
      const cleared = ai.resetConversation(channelId);
      if (!cleared) {
        return interaction.reply({ content: 'No conversation history to clear here.', flags: MessageFlags.Ephemeral });
      }
      return interaction.reply({ content: 'AI conversation history cleared for this channel.', flags: MessageFlags.Ephemeral });
    }

    return fail(interaction, 'Unknown subcommand.');
  },
};
