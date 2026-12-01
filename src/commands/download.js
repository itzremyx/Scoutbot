const path = require('path');
const {
  MessageFlags,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  AttachmentBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
} = require('discord.js');

const COLOR = 0xffb02e;
const BANNER = path.join(__dirname, '..', '..', 'assets', 'download-banner.png');
const GITHUB_URL = 'https://github.com/gentraxyz/scoutcode';
const WEBSITE_URL = 'https://scoutcode.dev';
const WINDOWS_URL = WEBSITE_URL + '/download/windows';
const MAC_URL = WEBSITE_URL + '/download/mac';
const LINUX_URL = WEBSITE_URL + '/download/linux';
const FALLBACK_VERSION = '0.1.16';

// Custom emoji uploaded to the main ScoutCode guild. When the command runs in a guild
// (or DM) where those icons aren't available, fall back to plain Unicode glyphs so the
// banner still renders identically everywhere.
const EMOJI = {
  windows: { custom: '<:windows:1577330257185214505>', plain: '🪟', id: '1577330257185214505' },
  macos:   { custom: '<:macos:1577330236066898021>',   plain: '🍎',   id: '1577330236066898021' },
  linux:   { custom: '<:linux:1577330281411776583>',   plain: '🐧',   id: '1577330281411776583' },
  github:  { custom: '<:GitHub:1577330057024774184>',  plain: '⭐',   id: '1577330057024774184' },
  web:     { custom: '<:web:1577330133168033812>',     plain: '🌐',   id: '1577330133168033812' },
};

// Resolves an emoji for the current interaction: custom guild emoji when available in the
// running guild, otherwise the plain Unicode fallback. Keeps buttons and text consistent.
function resolveEmoji(key, guild) {
  const e = EMOJI[key];
  if (guild && guild.emojis.cache.has(e.id)) return e.custom;
  return e.plain;
}

async function latestVersion() {
  try {
    const updates = require('../updates');
    const version = updates.lastKnownVersion();
    return version ? String(version).replace(/^v/i, '').trim() : FALLBACK_VERSION;
  } catch {
    return FALLBACK_VERSION;
  }
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('download')
    .setDescription('Download ScoutCode — the coding harness for any model'),

  EMOJI,
  resolveEmoji,

  async execute(interaction) {
    const version = await latestVersion();
    const banner = new AttachmentBuilder(BANNER).setName('scoutcode-download.png');
    const guild = interaction.guild;

    const windowsEmoji = resolveEmoji('windows', guild);
    const macosEmoji = resolveEmoji('macos', guild);
    const linuxEmoji = resolveEmoji('linux', guild);
    const githubEmoji = resolveEmoji('github', guild);
    const webEmoji = resolveEmoji('web', guild);

    const gallery = new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder()
        .setURL('attachment://scoutcode-download.png')
        .setDescription('ScoutCode — download'),
    );

    const title = new TextDisplayBuilder().setContent(
      '## [ScoutCode](' + WEBSITE_URL + ')\n' +
      'The coding harness for any model.',
    );

    const platforms = new TextDisplayBuilder().setContent(
      '**Latest version:** `v' + version + '`\n\n' +
      windowsEmoji + ' Windows · Windows 10 / 11 (x64)\n' +
      macosEmoji + ' macOS · Apple Silicon (M1-M5) or Intel\n' +
      linuxEmoji + ' Linux · AppImage works on almost every distro',
    );

    const buttons = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel('Windows')
        .setStyle(ButtonStyle.Link)
        .setEmoji(windowsEmoji)
        .setURL(WINDOWS_URL),
      new ButtonBuilder()
        .setLabel('macOS')
        .setStyle(ButtonStyle.Link)
        .setEmoji(macosEmoji)
        .setURL(MAC_URL),
      new ButtonBuilder()
        .setLabel('Linux')
        .setStyle(ButtonStyle.Link)
        .setEmoji(linuxEmoji)
        .setURL(LINUX_URL),
      new ButtonBuilder()
        .setLabel('Source code')
        .setStyle(ButtonStyle.Link)
        .setEmoji(githubEmoji)
        .setURL(GITHUB_URL),
      new ButtonBuilder()
        .setLabel('Website')
        .setStyle(ButtonStyle.Link)
        .setEmoji(webEmoji)
        .setURL(WEBSITE_URL),
    );

    const install = new TextDisplayBuilder().setContent(
      '## How to install\n' +
      'Download the `.exe`, open it and follow the installer. Windows 10 or 11 on 64-bit is required.\n\n' +
      '-# macOS is coming soon. Links update automatically with every new version.',
    );

    const container = new ContainerBuilder()
      .setAccentColor(COLOR)
      .addMediaGalleryComponents(gallery)
      .addTextDisplayComponents(title)
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(platforms)
      .addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small))
      .addActionRowComponents(buttons)
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(install);

    await interaction.deferReply();
    const sent = await interaction.channel.send({
      components: [container],
      files: [banner],
      flags: MessageFlags.IsComponentsV2,
    });
    await interaction.deleteReply().catch(() => {});
    const invocation = await interaction.channel.messages.fetch({ limit: 10 }).catch(() => null);
    const mine = invocation?.find((message) => message.interaction?.id === interaction.id);
    if (mine) await mine.delete().catch(() => {});
    return sent;
  },
};
