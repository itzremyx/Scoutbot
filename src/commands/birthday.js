const { ChannelType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { setBirthday, removeBirthday, listBirthdays } = require('../birthdays');
const store = require('../storage');
const { fail, hasPerm, makeEmbed } = require('../utils');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const birthday = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName('birthday')
    .setDescription('Set your birthday and have the server celebrate it')
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Save your birthday')
        .addIntegerOption((option) => option.setName('day').setDescription('Day of the month').setRequired(true).setMinValue(1).setMaxValue(31))
        .addIntegerOption((option) => option.setName('month').setDescription('Month').setRequired(true).setMinValue(1).setMaxValue(12)),
    )
    .addSubcommand((sub) => sub.setName('remove').setDescription('Delete your saved birthday'))
    .addSubcommand((sub) => sub.setName('list').setDescription('Show the upcoming birthdays'))
    .addSubcommand((sub) =>
      sub
        .setName('channel')
        .setDescription('Choose the channel that announces birthdays (Manage Server)')
        .addChannelOption((option) =>
          option.setName('channel').setDescription('Announcement channel').addChannelTypes(ChannelType.GuildText).setRequired(true),
        ),
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guild.id;

    if (sub === 'set') {
      const day = interaction.options.getInteger('day', true);
      const month = interaction.options.getInteger('month', true);
      const saved = setBirthday(guildId, interaction.user.id, month, day);
      if (!saved) return fail(interaction, 'That is not a real date.');
      return interaction.reply({
        embeds: [makeEmbed('success', 'Birthday saved', `${MONTHS[month - 1]} ${day}. I will announce it on the day.`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (sub === 'remove') {
      const removed = removeBirthday(guildId, interaction.user.id);
      return interaction.reply({
        embeds: [makeEmbed('info', removed ? 'Birthday removed' : 'No birthday saved', removed ? 'Your birthday was deleted.' : 'You had no saved birthday.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (sub === 'channel') {
      if (!hasPerm(interaction, PermissionFlagsBits.ManageGuild)) return fail(interaction, 'You need the Manage Server permission to do this.');
      const channel = interaction.options.getChannel('channel', true);
      store.guild(guildId).birthdayChannelId = channel.id;
      store.save();
      return interaction.reply({ embeds: [makeEmbed('success', 'Birthday channel set', `Birthdays will be announced in <#${channel.id}>.`)] });
    }

    const list = listBirthdays(guildId);
    if (!list.length) return interaction.reply({ embeds: [makeEmbed('info', 'No birthdays', 'Nobody has saved a birthday yet. Use `/birthday set`.')] });
    const lines = list.slice(0, 30).map((item) => {
      const when = item.days === 0 ? 'today' : item.days === 1 ? 'tomorrow' : `in ${item.days} days`;
      return `• <@${item.userId}> — ${MONTHS[item.month - 1]} ${item.day} (${when})`;
    });
    return interaction.reply({ embeds: [makeEmbed('info', 'Upcoming birthdays', lines.join('\n'))] });
  },
};

module.exports = birthday;
