const {
  GuildScheduledEventEntityType,
  GuildScheduledEventPrivacyLevel,
  GuildScheduledEventStatus,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const { fail, hasPerm, makeEmbed, truncate } = require('../utils');

const MANAGE = PermissionFlagsBits.ManageEvents;

function parseStart(input) {
  let value = String(input).trim().replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) value += ':00Z';
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)) value += 'Z';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const event = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName('event')
    .setDescription('Create and manage scheduled server events')
    .setDefaultMemberPermissions(MANAGE)
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Schedule a new event')
        .addStringOption((option) => option.setName('title').setDescription('Event name').setRequired(true).setMaxLength(100))
        .addStringOption((option) =>
          option.setName('start').setDescription('Start time — YYYY-MM-DD HH:MM in UTC or an ISO date').setRequired(true),
        )
        .addIntegerOption((option) =>
          option.setName('duration').setDescription('Length in minutes (default 60)').setMinValue(15).setMaxValue(1440),
        )
        .addStringOption((option) => option.setName('description').setDescription('What the event is about').setMaxLength(1000))
        .addStringOption((option) => option.setName('location').setDescription('Where it happens (default: Discord)').setMaxLength(100)),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('List upcoming events'))
    .addSubcommand((sub) =>
      sub
        .setName('cancel')
        .setDescription('Delete a scheduled event')
        .addStringOption((option) => option.setName('event').setDescription('Event id (shown by /event list)').setRequired(true)),
    ),

  async execute(interaction) {
    if (!hasPerm(interaction, MANAGE)) return fail(interaction, 'You need the Manage Events permission to do this.');

    const sub = interaction.options.getSubcommand();
    const guild = interaction.guild;

    if (sub === 'create') {
      const start = parseStart(interaction.options.getString('start', true));
      if (!start) return fail(interaction, 'Could not read that start time. Use `YYYY-MM-DD HH:MM` (UTC) or an ISO date.');
      if (start.getTime() <= Date.now()) return fail(interaction, 'The start time must be in the future.');
      const duration = interaction.options.getInteger('duration') ?? 60;
      const location = interaction.options.getString('location') ?? 'Discord';

      const created = await guild.scheduledEvents
        .create({
          name: interaction.options.getString('title', true),
          description: interaction.options.getString('description') ?? undefined,
          scheduledStartTime: start,
          scheduledEndTime: new Date(start.getTime() + duration * 60_000),
          privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
          entityType: GuildScheduledEventEntityType.External,
          entityMetadata: { location },
        })
        .catch(() => null);
      if (!created) return fail(interaction, 'Discord refused to create the event. Check my Manage Events permission.');

      return interaction.reply({
        embeds: [
          makeEmbed(
            'success',
            'Event scheduled',
            `**${created.name}**\n**Starts:** <t:${Math.floor(start.getTime() / 1000)}:f>\n**Ends:** <t:${Math.floor((start.getTime() + duration * 60_000) / 1000)}:t>\n**Where:** ${truncate(location, 100)}\n**Id:** ${created.id}`,
          ),
        ],
      });
    }

    if (sub === 'list') {
      const events = await guild.scheduledEvents.fetch().catch(() => null);
      if (!events) return fail(interaction, 'Could not load the scheduled events.');
      const upcoming = [...events.values()]
        .filter((item) => item.status === GuildScheduledEventStatus.Scheduled)
        .sort((a, b) => (a.scheduledStartTimestamp ?? 0) - (b.scheduledStartTimestamp ?? 0));
      if (!upcoming.length) {
        return interaction.reply({ embeds: [makeEmbed('info', 'No upcoming events', 'Use `/event create` to schedule one.')] });
      }
      const lines = upcoming.slice(0, 25).map(
        (item) => `• **${truncate(item.name, 80)}** — <t:${Math.floor((item.scheduledStartTimestamp ?? 0) / 1000)}:f>\n  id: \`${item.id}\``,
      );
      return interaction.reply({ embeds: [makeEmbed('info', `${upcoming.length} upcoming event(s)`, lines.join('\n'))] });
    }

    const id = interaction.options.getString('event', true).trim();
    const target = await guild.scheduledEvents.fetch(id).catch(() => null);
    if (!target) return fail(interaction, 'No scheduled event with that id.');
    await target.delete().catch(() => {});
    return interaction.reply({ embeds: [makeEmbed('success', 'Event cancelled', `Deleted **${truncate(target.name, 100)}**.`)] });
  },
};

module.exports = event;
