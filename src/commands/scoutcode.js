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
    .setDescription('Download ScoutCode for Windows, macOS and Linux'),

  async execute(interaction) {
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('⬇️ Download ScoutCode')
      .setURL(DOWNLOAD_URL)
      .setDescription(
        'ScoutCode is an open source (MIT) desktop app for AI-assisted coding.\n' +
        'This bot supports ScoutCode and can answer questions about it.\n\n' +
        '**Latest version:** see the changelog below • Released regularly\n\n'
      )
      .addFields(
        {
          name: '🪟 Windows · Windows 10 / 11',
          value: 'Download the `.exe` installer from the link below.\n' +
            '<' + DOWNLOAD_WINDOWS + '>',
          inline: false,
        },
        {
          name: '🍎 macOS · Apple Silicon (M1-M5) or Intel',
          value: 'Download the `.dmg`, drag ScoutCode into Applications.\n' +
            '<' + DOWNLOAD_MAC + '>',
          inline: false,
        },
        {
          name: '🐧 Linux · AppImage works on almost every distro',
          value: '`.deb` for Debian / Ubuntu also available.\n' +
            '<' + DOWNLOAD_LINUX + '>',
          inline: false,
        },
        {
          name: '📦 All downloads',
          value: '<' + DOWNLOAD_URL + '>',
          inline: true,
        },
        {
          name: '💻 Source code',
          value: '<' + GITHUB_URL + '>',
          inline: true,
        },
        {
          name: '🌐 Website',
          value: '<' + WEBSITE_URL + '>',
          inline: true,
        },
        {
          name: '📖 Changelog',
          value: '<' + CHANGELOG_URL + '>',
          inline: false,
        }
      )
      .setThumbnail('https://github.com/gentraxyz.png')
      .setFooter({ text: 'ScoutCode • MIT license by Gentra' })
      .setTimestamp();

    await interaction.reply({ embeds: [embed] });
  },
};
