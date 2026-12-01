const { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { searchTranscripts } = require('../ticket-search');
const { TICKET_TYPES } = require('../tickets');
const { fail, hasPerm, makeEmbed, truncate } = require('../utils');

const STAFF = PermissionFlagsBits.ManageMessages;

// Date strings are accepted as YYYY-MM-DD; anything else is ignored rather than guessed.
function parseDate(raw, endOfDay = false) {
  if (!raw) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const [, year, month, day] = match;
  const date = Date.UTC(Number(year), Number(month) - 1, Number(day), endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0);
  return Number.isFinite(date) ? date : null;
}

module.exports = {
  guildOnly: true,

  data: new SlashCommandBuilder()
    .setName('ticket-search')
    .setDescription('Search archived tickets by keyword, member or type')
    .setDefaultMemberPermissions(STAFF)
    .addStringOption((option) =>
      option.setName('keyword').setDescription('Word or phrase to look for').setRequired(false).setMaxLength(200),
    )
    .addUserOption((option) =>
      option.setName('member').setDescription('Only tickets opened by this member').setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName('type')
        .setDescription('Only tickets of this type')
        .setRequired(false)
        .addChoices(
          ...Object.entries(TICKET_TYPES).map(([value, info]) => ({ name: info.label, value })),
        ),
    )
    .addStringOption((option) =>
      option.setName('after').setDescription('Closed on or after this date (YYYY-MM-DD)').setRequired(false),
    )
    .addStringOption((option) =>
      option.setName('before').setDescription('Closed on or before this date (YYYY-MM-DD)').setRequired(false),
    ),

  async execute(interaction) {
    if (!hasPerm(interaction, STAFF)) return fail(interaction, 'You need Manage Messages to search tickets.');

    const keyword = interaction.options.getString('keyword');
    const member = interaction.options.getUser('member');
    const type = interaction.options.getString('type');
    const afterRaw = interaction.options.getString('after');
    const beforeRaw = interaction.options.getString('before');

    if (!keyword && !member && !type && !afterRaw && !beforeRaw) {
      return fail(interaction, 'Provide at least one filter: keyword, member, type, after or before.');
    }

    const after = parseDate(afterRaw);
    const before = parseDate(beforeRaw, true);
    if (afterRaw && after === null) return fail(interaction, 'Invalid `after` date. Use YYYY-MM-DD.');
    if (beforeRaw && before === null) return fail(interaction, 'Invalid `before` date. Use YYYY-MM-DD.');

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    let hits = searchTranscripts({ keyword, userId: member?.id ?? null, type });
    if (after !== null) hits = hits.filter((hit) => (hit.meta.closedAt ?? 0) >= after);
    if (before !== null) hits = hits.filter((hit) => (hit.meta.closedAt ?? 0) <= before);

    const filters = [
      keyword && `keyword **${truncate(keyword, 80)}**`,
      member && `opened by ${member}`,
      type && `type **${TICKET_TYPES[type]?.label ?? type}**`,
      afterRaw && `closed after **${afterRaw}**`,
      beforeRaw && `closed before **${beforeRaw}**`,
    ].filter(Boolean);

    if (!hits.length) {
      return interaction.editReply({
        embeds: [makeEmbed('info', 'No matching ticket', `Nothing matched:\n${filters.join('\n')}`)],
      });
    }

    const rows = hits.map((hit) => {
      const { meta } = hit;
      const closed = meta.closedAt ? `<t:${Math.floor(meta.closedAt / 1000)}:R>` : 'unknown date';
      const head = `\`${truncate(hit.name, 60)}\` — ${meta.typeLabel ?? meta.type ?? 'ticket'} by <@${meta.userId}> — ${closed}${
        hit.matches > 1 ? ` — **${hit.matches}** hits` : ''
      }`;
      return hit.snippet ? `${head}\n> ${truncate(hit.snippet, 220)}` : head;
    });

    return interaction.editReply({
      embeds: [
        makeEmbed(
          'info',
          `🔎 ${hits.length} matching ticket(s)`,
          truncate(`${filters.join(' • ')}\n\n${rows.join('\n\n')}`, 3900),
        ),
      ],
    });
  },
};
