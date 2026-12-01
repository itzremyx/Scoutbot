const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

const GITHUB_URL = 'https://github.com/gentraxyz/scoutcode';
const WEBSITE_URL = 'https://scoutcode.dev';
const DOWNLOAD_URL = WEBSITE_URL + '/download';
const DOWNLOAD_WINDOWS = DOWNLOAD_URL + '/windows';
const DOWNLOAD_MAC = DOWNLOAD_URL + '/mac';
const DOWNLOAD_LINUX = DOWNLOAD_URL + '/linux';
const CHANGELOG_URL = GITHUB_URL + '/blob/main/CHANGELOG.md';

module.exports = {
  data: new SlashCommandBuilder()
    .setName('scoutcode')
    .setDescription('About ScoutCode — the open source coding harness this bot supports'),

  async execute(interaction) {
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('ScoutCode — open source AI coding harness')
      .setURL(GITHUB_URL)
      .setDescription(
        'ScoutCode is an open source (MIT) desktop app for AI-assisted coding.\n' +
        'This bot supports ScoutCode and can answer questions about it.\n\n' +
        '**🔗 Website:** <' + WEBSITE_URL + '>\n' +
        '**💻 Source code:** <' + GITHUB_URL + '>\n' +
        '**⬇️ Download:** <' + DOWNLOAD_URL + '>\n' +
        '   • Windows: <' + DOWNLOAD_WINDOWS + '>\n' +
        '   • macOS: <' + DOWNLOAD_MAC + '>\n' +
        '   • Linux: <' + DOWNLOAD_LINUX + '>\n' +
        '**📖 Changelog:** <' + CHANGELOG_URL + '>\n\n' +
        'The repository is public — anyone can read how it was made.'
      )
      .addFields(
        {
          name: 'About',
          value: 'ScoutCode is the open source coding harness this bot is built around and supports.',
          inline: false,
        },
        {
          name: 'License',
          value: 'MIT',
          inline: true,
        },
        {
          name: 'Repository',
          value: 'https://github.com/gentraxyz/scoutcode',
          inline: true,
        }
      )
      .setThumbnail('https://github.com/gentraxyz.png')
      .setFooter({ text: 'ScoutCode • MIT license by Gentra' })
      .setTimestamp();

    await interaction.reply({ embeds: [embed], flags: 64 });
  },
};
