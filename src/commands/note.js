const {
  MessageFlags,
  ActionRowBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
} = require('discord.js');
const { addNote, listNotes, removeNote } = require('../notes');
const { fail, hasPerm, makeEmbed, truncate } = require('../utils');

const NOTE_PERMISSION = PermissionFlagsBits.ModerateMembers;
const NO_PERMISSION = 'You need the Moderate Members permission to manage notes.';

function buildNotesView(guildId, userId) {
  const notes = listNotes(guildId, userId);
  if (!notes.length) {
    return { embeds: [makeEmbed('info', 'No notes', `<@${userId}> has no moderator notes.`)], components: [] };
  }
  const lines = notes.map(
    (note) =>
      `**#${note.id}** • <t:${Math.floor(note.at / 1000)}:d> by ${note.authorId ? `<@${note.authorId}>` : 'unknown'}\n${note.text}`,
  );
  const embed = makeEmbed(
    'info',
    `${notes.length} note(s)`,
    truncate(`**Member:** <@${userId}>\n\n${lines.join('\n\n')}`, 4000),
  );
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`note:remove:${userId}`)
    .setPlaceholder('Select a note to delete')
    .addOptions(
      notes.slice(0, 25).map((note) => ({
        label: truncate(`#${note.id} — ${note.text}`, 100),
        value: String(note.id),
      })),
    );
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(menu)] };
}

async function handleNoteSelect(interaction) {
  if (!hasPerm(interaction, NOTE_PERMISSION)) {
    return interaction.reply({ content: NO_PERMISSION, flags: MessageFlags.Ephemeral });
  }
  const userId = interaction.customId.split(':')[2];
  const noteId = Number(interaction.values[0]);
  const removed = removeNote(interaction.guild.id, userId, noteId);
  if (!removed) {
    return interaction.update({ ...buildNotesView(interaction.guild.id, userId), content: 'That note no longer exists.' });
  }
  return interaction.update({ ...buildNotesView(interaction.guild.id, userId), content: `Deleted note #${noteId}.` });
}

const note = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName('note')
    .setDescription('Private moderator notes about a member')
    .setDefaultMemberPermissions(NOTE_PERMISSION)
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Add a note to a member')
        .addUserOption((option) => option.setName('user').setDescription('Member to note').setRequired(true))
        .addStringOption((option) => option.setName('text').setDescription('The note').setRequired(true).setMaxLength(1000)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('list')
        .setDescription('List the notes about a member')
        .addUserOption((option) => option.setName('user').setDescription('Member to check').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Delete a note from a member')
        .addUserOption((option) => option.setName('user').setDescription('Member to edit').setRequired(true))
        .addIntegerOption((option) => option.setName('note_id').setDescription('Note to delete (leave empty to pick from a list)').setMinValue(1)),
    ),

  async execute(interaction) {
    if (!hasPerm(interaction, NOTE_PERMISSION)) return fail(interaction, NO_PERMISSION);

    const sub = interaction.options.getSubcommand();
    const user = interaction.options.getUser('user', true);
    const guildId = interaction.guild.id;

    if (sub === 'add') {
      const text = interaction.options.getString('text', true);
      const saved = addNote(guildId, { userId: user.id, text, authorId: interaction.user.id });
      return interaction.reply({
        embeds: [makeEmbed('success', 'Note saved', `Added note #${saved.id} to <@${user.id}>.`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (sub === 'list') {
      return interaction.reply({ ...buildNotesView(guildId, user.id), flags: MessageFlags.Ephemeral });
    }

    const noteId = interaction.options.getInteger('note_id');
    if (noteId === null) {
      return interaction.reply({ ...buildNotesView(guildId, user.id), flags: MessageFlags.Ephemeral });
    }
    const removed = removeNote(guildId, user.id, noteId);
    if (!removed) return fail(interaction, `<@${user.id}> has no note #${noteId}.`);
    return interaction.reply({
      embeds: [makeEmbed('success', 'Note deleted', `Deleted note #${noteId} from <@${user.id}>.`)],
      flags: MessageFlags.Ephemeral,
    });
  },
};

module.exports = { note, handleNoteSelect };
