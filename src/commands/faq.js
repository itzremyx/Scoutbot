const { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const store = require('../storage');
const { fail, hasPerm, makeEmbed, truncate } = require('../utils');

const MAX_FAQ = 50;
const MAX_CONTENT = 1900;

function faqStore(guildId) {
  const guild = store.guild(guildId);
  guild.faq ??= {};
  return guild.faq;
}

const normalize = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, '-');

function nameOption(option) {
  return option.setName('name').setDescription('FAQ name').setRequired(true).setMaxLength(50).setAutocomplete(true);
}

function contentOption(option) {
  return option.setName('content').setDescription('The answer text').setRequired(true).setMaxLength(MAX_CONTENT);
}

const MANAGE = PermissionFlagsBits.ManageMessages;

async function manageCheck(interaction) {
  if (!hasPerm(interaction, MANAGE)) {
    await fail(interaction, 'You need the Manage Messages permission to edit FAQs.');
    return false;
  }
  return true;
}

module.exports = {
  guildOnly: true,

  data: new SlashCommandBuilder()
    .setName('faq')
    .setDescription('Frequently Asked Questions — saved answers anyone can view')
    .addSubcommand((sub) =>
      sub.setName('show').setDescription('Show a FAQ entry').addStringOption(nameOption),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('List every FAQ'))
    .addSubcommand((sub) =>
      sub.setName('add').setDescription('Save a new FAQ').addStringOption(nameOption).addStringOption(contentOption),
    )
    .addSubcommand((sub) =>
      sub.setName('edit').setDescription('Replace the text of a FAQ').addStringOption(nameOption).addStringOption(contentOption),
    )
    .addSubcommand((sub) =>
      sub.setName('remove').setDescription('Delete a FAQ').addStringOption(nameOption),
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const faqs = faqStore(interaction.guild.id);

    if (sub === 'show') {
      const name = normalize(interaction.options.getString('name', true));
      const faq = faqs[name];
      if (!faq) return fail(interaction, `There is no FAQ named **${name}**. Use \`/faq list\` to see them.`);
      const embed = makeEmbed('info', `❓ ${faq.title || name}`, truncate(faq.content, 3900));
      return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
    }

    if (sub === 'list') {
      const names = Object.keys(faqs).sort();
      if (!names.length) return fail(interaction, 'This server has no FAQs yet. Use `/faq add` to create one.');
      return interaction.reply({
        embeds: [
          makeEmbed(
            'info',
            `❓ FAQs (${names.length})`,
            truncate(names.map((n) => `\`${n}\``).join(', '), 3900),
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (!(await manageCheck(interaction))) return;

    if (sub === 'add') {
      const name = normalize(interaction.options.getString('name', true));
      if (!name) return fail(interaction, 'The FAQ name cannot be empty.');
      if (faqs[name]) return fail(interaction, `A FAQ named **${name}** already exists. Use \`/faq edit\`.`);
      if (Object.keys(faqs).length >= MAX_FAQ) return fail(interaction, `The server already has ${MAX_FAQ} FAQs. Remove one first.`);

      faqs[name] = {
        title: interaction.options.getString('name', true).trim(), // preserve original casing for display
        content: interaction.options.getString('content', true).trim(),
        createdBy: interaction.user.id,
        createdAt: Date.now(),
      };
      store.save();
      return interaction.reply({
        embeds: [makeEmbed('success', 'FAQ saved', `Use \`/faq show name:${name}\` to view it.`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    const name = normalize(interaction.options.getString('name', true));
    if (!faqs[name]) return fail(interaction, `There is no FAQ named **${name}**.`);

    if (sub === 'edit') {
      faqs[name].content = interaction.options.getString('content', true).trim();
      faqs[name].editedBy = interaction.user.id;
      faqs[name].editedAt = Date.now();
      store.save();
      return interaction.reply({
        embeds: [makeEmbed('success', 'FAQ updated', `**${name}** now has new text.`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    delete faqs[name];
    store.save();
    return interaction.reply({
      embeds: [makeEmbed('success', 'FAQ removed', `**${name}** was deleted.`)],
      flags: MessageFlags.Ephemeral,
    });
  },

  // Called by index.js when the user selects the name option (autocomplete).
  async autocomplete(interaction) {
    const focused = interaction.options.getFocused().toLowerCase();
    const faqs = faqStore(interaction.guild.id);
    const names = Object.keys(faqs).filter((n) => n.includes(focused)).sort().slice(0, 25);
    return interaction.respond(names.map((n) => ({ name: faqs[n].title || n, value: n })));
  },
};