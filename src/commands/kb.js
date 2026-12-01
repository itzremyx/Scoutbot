const { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const store = require('../storage');
const { fail, hasPerm, makeEmbed, truncate } = require('../utils');

const MAX_KB = 50;
const MAX_CONTENT = 1900;

function kbStore(guildId) {
  return store.kbStore(guildId);
}

const normalize = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, '-');

function nameOption(option) {
  return option.setName('name').setDescription('Entry name').setRequired(true).setMaxLength(50).setAutocomplete(true);
}

function contentOption(option) {
  return option.setName('content').setDescription('The entry text').setRequired(true).setMaxLength(MAX_CONTENT);
}

// Optional display title. The name stays the lookup key, so renaming the key never rewrites the title.
function titleOption(option) {
  return option.setName('title').setDescription('Display title (defaults to the name)').setRequired(false).setMaxLength(80);
}

const MANAGE = PermissionFlagsBits.ManageGuild;

async function manageCheck(interaction) {
  if (!hasPerm(interaction, MANAGE)) {
    await fail(interaction, 'You need the Manage Server permission to edit the knowledge base.');
    return false;
  }
  return true;
}

module.exports = {
  guildOnly: true,

  data: new SlashCommandBuilder()
    .setName('kb')
    .setDescription('Server knowledge base — entries injected into the AI prompt')
    .addSubcommand((sub) =>
      sub.setName('show').setDescription('Show a knowledge entry').addStringOption(nameOption),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('List every knowledge entry'))
    .addSubcommand((sub) =>
      sub.setName('add').setDescription('Save a new knowledge entry').addStringOption(nameOption).addStringOption(contentOption).addStringOption(titleOption),
    )
    .addSubcommand((sub) =>
      sub.setName('edit').setDescription('Replace the text of an entry').addStringOption(nameOption).addStringOption(contentOption).addStringOption(titleOption),
    )
    .addSubcommand((sub) =>
      sub.setName('remove').setDescription('Delete a knowledge entry').addStringOption(nameOption),
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const kbs = kbStore(interaction.guild.id);

    if (sub === 'show') {
      const name = normalize(interaction.options.getString('name', true));
      const entry = kbs[name];
      if (!entry) return fail(interaction, `There is no entry named **${name}**. Use \`/kb list\` to see them.`);
      const embed = makeEmbed('info', `📚 ${entry.title || name}`, truncate(entry.content, 3900));
      return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
    }

    if (sub === 'list') {
      const names = Object.keys(kbs).sort();
      if (!names.length) return fail(interaction, 'This server has no knowledge entries yet. Use `/kb add` to create one.');
      return interaction.reply({
        embeds: [
          makeEmbed(
            'info',
            `📚 Knowledge base (${names.length})`,
            truncate(names.map((n) => `\`${n}\``).join(', '), 3900),
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (!(await manageCheck(interaction))) return;

    if (sub === 'add') {
      const name = normalize(interaction.options.getString('name', true));
      if (!name) return fail(interaction, 'The entry name cannot be empty.');
      if (kbs[name]) return fail(interaction, `An entry named **${name}** already exists. Use \`/kb edit\`.`);
      if (Object.keys(kbs).length >= MAX_KB) return fail(interaction, `The server already has ${MAX_KB} knowledge entries. Remove one first.`);

      kbs[name] = {
        title: interaction.options.getString('title')?.trim() || interaction.options.getString('name', true).trim(),
        content: interaction.options.getString('content', true).trim(),
        createdBy: interaction.user.id,
        createdAt: Date.now(),
      };
      store.save();
      return interaction.reply({
        embeds: [makeEmbed('success', 'Knowledge entry saved', `Use \`/kb show name:${name}\` to view it.`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    const name = normalize(interaction.options.getString('name', true));
    if (!kbs[name]) return fail(interaction, `There is no entry named **${name}**.`);

    if (sub === 'edit') {
      // The name is only the key: a title given here renames the display without moving the entry,
      // so an entry added as "hello world" can become "Hello World" without being recreated.
      const newTitle = interaction.options.getString('title')?.trim();
      if (newTitle) kbs[name].title = newTitle;
      kbs[name].content = interaction.options.getString('content', true).trim();
      kbs[name].editedBy = interaction.user.id;
      kbs[name].editedAt = Date.now();
      store.save();
      return interaction.reply({
        embeds: [makeEmbed('success', 'Knowledge entry updated', `**${name}** now has new text.`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    delete kbs[name];
    store.save();
    return interaction.reply({
      embeds: [makeEmbed('success', 'Knowledge entry removed', `**${name}** was deleted.`)],
      flags: MessageFlags.Ephemeral,
    });
  },

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused().toLowerCase();
    const kbs = kbStore(interaction.guild.id);
    const names = Object.keys(kbs).filter((n) => n.includes(focused)).sort().slice(0, 25);
    return interaction.respond(names.map((n) => ({ name: kbs[n].title || n, value: n })));
  },
};