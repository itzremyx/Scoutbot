const { MessageFlags, SlashCommandBuilder } = require('discord.js');
const { getSuggestionStats, suggestionStore } = require('../suggestions');
const { makeEmbed, truncate } = require('../utils');

const LABELS = {
  open: 'Open',
  in_progress: 'In Progress',
  approved: 'Approved',
  waiting_for_review: 'Waiting for Review',
  accepted: 'Done',
  declined: 'Declined',
  duplicate: 'Duplicate',
};

const STATUS_FILTERS = [
  ['open', 'Open / pending'],
  ['in_progress', 'In Progress'],
  ['approved', 'Approved'],
  ['waiting_for_review', 'Waiting for Review'],
  ['all', 'All suggestions'],
];

const data = new SlashCommandBuilder()
  .setName('suggestions')
  .setDescription('Browse suggestion posts and statistics')
  .addSubcommand((subcommand) => subcommand
    .setName('list')
    .setDescription('List open or pending suggestions')
    .addStringOption((option) => option
      .setName('status')
      .setDescription('Which suggestions to show')
      .addChoices(...STATUS_FILTERS.map(([value, name]) => ({ name, value }))))
    .addIntegerOption((option) => option
      .setName('limit')
      .setDescription('Maximum number of posts')
      .setMinValue(1)
      .setMaxValue(20)))
  .addSubcommand((subcommand) => subcommand.setName('stats').setDescription('Show suggestion statistics'));

function matches(status, filter) {
  if (filter === 'all') return true;
  if (filter === 'open') return ['open', 'in_progress', 'approved', 'waiting_for_review'].includes(status);
  return status === filter;
}

function duration(ms) {
  if (!ms) return 'n/a';
  const hours = ms / 3_600_000;
  if (hours < 24) return `${hours.toFixed(1)} hours`;
  return `${(hours / 24).toFixed(1)} days`;
}

async function listSuggestions(interaction) {
  const filter = interaction.options.getString('status') ?? 'open';
  const limit = interaction.options.getInteger('limit') ?? 10;
  const records = Object.entries(suggestionStore(interaction.guild.id))
    .map(([threadId, suggestion]) => ({ threadId, suggestion, status: suggestion.status ?? 'open' }))
    .filter(({ status }) => matches(status, filter))
    .sort((a, b) => (b.suggestion.createdAt ?? 0) - (a.suggestion.createdAt ?? 0))
    .slice(0, limit);

  const lines = [];
  for (const { threadId, suggestion, status } of records) {
    const thread = await interaction.guild.channels.fetch(threadId).catch(() => null);
    const link = thread?.url ?? `https://discord.com/channels/${interaction.guild.id}/${threadId}`;
    lines.push(`• [${truncate(suggestion.title ?? thread?.name ?? 'Suggestion', 80)}](${link}) — **${LABELS[status] ?? status}** <t:${Math.floor((suggestion.createdAt ?? Date.now()) / 1000)}:R>`);
  }
  const description = lines.length ? lines.join('\n') : 'No suggestions match this filter.';
  return interaction.reply({ embeds: [makeEmbed('info', `Suggestions: ${filter === 'open' ? 'open and pending' : (LABELS[filter] ?? 'all')}`, description)], flags: MessageFlags.SuppressNotifications });
}

async function showStats(interaction) {
  const stats = getSuggestionStats(interaction.guild.id);
  const statuses = Object.entries(stats.byStatus).map(([status, count]) => `**${LABELS[status] ?? status}:** ${count}`).join('\n') || 'No suggestions yet.';
  return interaction.reply({ embeds: [makeEmbed('info', 'Suggestion statistics', `**Total:** ${stats.total}\n**Open / pending:** ${stats.open}\n**Resolved:** ${stats.resolved}\n**Average time to resolve:** ${duration(stats.averageResolutionMs)}\n\n${statuses}`)] });
}

module.exports = {
  guildOnly: true,
  data,
  async execute(interaction) {
    if (!interaction.guild) return interaction.reply({ content: 'Use this command in a server.', flags: MessageFlags.Ephemeral });
    if (interaction.options.getSubcommand() === 'stats') return showStats(interaction);
    return listSuggestions(interaction);
  },
};
