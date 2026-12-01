const { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { createTicket } = require('../tickets');
const { createReport, openGitHubIssue } = require('../report');
const { fail, makeEmbed } = require('../utils');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('report')
    .setDescription('Submit a bug report or a problem report')
    .addStringOption((option) =>
      option
        .setName('category')
        .setDescription('What kind of problem is this')
        .setRequired(true)
        .addChoices(
          { name: 'Bug', value: 'bug' },
          { name: 'Suggestion', value: 'suggestion' },
          { name: 'Other', value: 'other' },
        ),
    )
    .addStringOption((option) =>
      option
        .setName('description')
        .setDescription('Describe the problem in as much detail as you can')
        .setRequired(true),
    ),

  guildOnly: true,

  async execute(interaction) {
    const category = interaction.options.getString('category', true);
    const description = interaction.options.getString('description', true);

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    // 1. Store the report durably on the guild record.
    const reportEntry = createReport(interaction.guild.id, interaction.user.id, category, description);

    // 2. Open the ticket carrying the report details (AI greets, staff takes over).
    const result = await createTicket(
      interaction.guild,
      interaction.user,
      'report',
      interaction.client,
      description,
      category,
    );

    if (result.blocked) {
      return interaction.editReply({ embeds: [makeEmbed('warn', 'Report ticket', result.reply)], flags: MessageFlags.Ephemeral });
    }

    // 3. Open a GitHub issue in the background so the tracker gets a real issue,
    // announced inside the freshly opened ticket channel.
    openGitHubIssue(interaction.guild.id, reportEntry, result).catch(() => {});

    return interaction.editReply({
      embeds: [
        makeEmbed(
          'success',
          'Report ticket opened',
          `Your report has been recorded in <#${result.id}>. A member of the support team will review it shortly.\n\n**Category:** ${category}\n**Description:** ${description}`,
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
  },
};
