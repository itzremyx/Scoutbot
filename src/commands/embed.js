const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
} = require('discord.js');
const { fail, hasPerm, truncate } = require('../utils');

const BUILDER_TTL_MS = 15 * 60_000;

const COLORS = {
  blurple: 0x5865f2,
  green: 0x57f287,
  yellow: 0xfee75c,
  red: 0xed4245,
  purple: 0x9b59b6,
  gray: 0x99aab5,
  black: 0x23272a,
  white: 0xffffff,
};

const pending = new Map();

function prune() {
  const now = Date.now();
  for (const [token, entry] of pending) {
    if (now - entry.at > BUILDER_TTL_MS) pending.delete(token);
  }
}

function sendableChannels(guild) {
  const me = guild.members.me;
  if (!me) return guild.channels.cache.filter(() => false);
  return guild.channels.cache
    .filter((channel) => {
      if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) return false;
      return channel.permissionsFor(me)?.has(PermissionFlagsBits.SendMessages) ?? false;
    })
    .sort((a, b) => a.rawPosition - b.rawPosition);
}

function buildEmbed(entry) {
  const embed = new EmbedBuilder()
    .setColor(COLORS[entry.color] ?? COLORS.blurple)
    .setDescription(entry.description)
    .setTimestamp();
  if (entry.title) embed.setTitle(truncate(entry.title, 256));
  if (entry.footer) embed.setFooter({ text: truncate(entry.footer, 2048) });
  if (entry.image && /^https?:\/\//i.test(entry.image)) embed.setImage(entry.image);
  return embed;
}

function builderPayload(entry) {
  const channels = sendableChannels(entry.guild);
  if (!channels.size) {
    return { content: 'I cannot find a text channel I am allowed to post in on this server.', embeds: [], components: [] };
  }

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`embed:channel:${entry.token}`)
    .setPlaceholder('Pick the channel to post in')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(
      channels.first(25).map((channel) => ({
        label: truncate(`#${channel.name}`, 100),
        value: channel.id,
        description: truncate(channel.parent?.name ? `in ${channel.parent.name}` : 'Text channel', 100),
        default: entry.channelId === channel.id,
      })),
    );

  const button = new ButtonBuilder()
    .setCustomId(`embed:send:${entry.token}`)
    .setLabel(entry.channelId ? 'Post embed' : 'Pick a channel first')
    .setStyle(ButtonStyle.Success)
    .setDisabled(!entry.channelId);

  const content = entry.channelId
    ? `Preview — nothing has been posted yet. Target: <#${entry.channelId}>.`
    : 'Preview — nothing has been posted yet. Pick a channel below, then press Post.';

  return {
    content,
    embeds: [buildEmbed(entry)],
    components: [
      new ActionRowBuilder().addComponents(menu),
      new ActionRowBuilder().addComponents(
        button,
        new ButtonBuilder().setCustomId(`embed:cancel:${entry.token}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function expiredPayload() {
  return { content: 'This embed builder expired. Run /embed again.', embeds: [], components: [] };
}

function mayManage(interaction, entry) {
  if (interaction.user.id === entry.userId) return true;
  return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
}

async function handleEmbedSelect(interaction) {
  prune();
  const entry = pending.get(interaction.customId.split(':')[2]);
  if (!entry) return interaction.update(expiredPayload());
  if (!mayManage(interaction, entry)) {
    return interaction.reply({ content: 'This embed belongs to someone else. Run /embed yourself.', flags: MessageFlags.Ephemeral });
  }
  entry.channelId = interaction.values[0];
  entry.at = Date.now();
  return interaction.update(builderPayload(entry));
}

async function handleEmbedButton(interaction) {
  prune();
  const [, action, token] = interaction.customId.split(':');
  const entry = pending.get(token);
  if (!entry) return interaction.update(expiredPayload());
  if (!mayManage(interaction, entry)) {
    return interaction.reply({ content: 'This embed belongs to someone else. Run /embed yourself.', flags: MessageFlags.Ephemeral });
  }

  if (action === 'cancel') {
    pending.delete(token);
    return interaction.update({ content: 'Embed cancelled. Nothing was posted.', embeds: [], components: [] });
  }
  if (action !== 'send') return undefined;
  if (!entry.channelId) {
    return interaction.reply({ content: 'Pick a channel first.', flags: MessageFlags.Ephemeral });
  }

  await interaction.deferUpdate();
  const channel = await entry.guild.channels.fetch(entry.channelId).catch(() => null);
  if (!channel?.isTextBased()) {
    pending.delete(token);
    return interaction.editReply({ content: 'That channel is no longer available.', embeds: [], components: [] });
  }

  try {
    await channel.send({ embeds: [buildEmbed(entry)] });
  } catch (err) {
    return interaction.editReply({ content: `Could not post the embed: ${err.message}`, embeds: [], components: [] });
  }
  pending.delete(token);
  return interaction.editReply({ content: `Embed posted in <#${entry.channelId}>.`, embeds: [], components: [] });
}

const embed = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName('embed')
    .setDescription('Build a formatted embed, preview it, then post it in a channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addStringOption((option) =>
      option.setName('description').setDescription('Main text of the embed').setRequired(true).setMaxLength(4000),
    )
    .addStringOption((option) => option.setName('title').setDescription('Embed title').setMaxLength(256))
    .addStringOption((option) =>
      option
        .setName('color')
        .setDescription('Embed colour (default: blurple)')
        .addChoices(
          { name: 'Blurple', value: 'blurple' },
          { name: 'Green', value: 'green' },
          { name: 'Yellow', value: 'yellow' },
          { name: 'Red', value: 'red' },
          { name: 'Purple', value: 'purple' },
          { name: 'Gray', value: 'gray' },
          { name: 'Black', value: 'black' },
          { name: 'White', value: 'white' },
        ),
    )
    .addStringOption((option) => option.setName('footer').setDescription('Small footer text').setMaxLength(2048))
    .addStringOption((option) => option.setName('image').setDescription('Image URL shown under the text'))
    .addChannelOption((option) =>
      option.setName('channel').setDescription('Channel to post in (preselected in the picker)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
    ),

  async execute(interaction) {
    if (!hasPerm(interaction, PermissionFlagsBits.ManageMessages)) {
      return fail(interaction, 'You need the Manage Messages permission to do this.');
    }
    const guild = interaction.guild;
    const channels = sendableChannels(guild);
    if (!channels.size) {
      return fail(interaction, 'I cannot post in any text channel of this server. Check my Send Messages permission.');
    }

    const preset = interaction.options.getChannel('channel');
    prune();
    const token = Math.random().toString(36).slice(2, 10);
    const entry = {
      token,
      userId: interaction.user.id,
      guild,
      title: (interaction.options.getString('title') ?? '').trim(),
      description: interaction.options.getString('description', true),
      color: interaction.options.getString('color') ?? 'blurple',
      footer: (interaction.options.getString('footer') ?? '').trim(),
      image: (interaction.options.getString('image') ?? '').trim(),
      channelId: preset && channels.has(preset.id) ? preset.id : null,
      at: Date.now(),
    };
    pending.set(token, entry);
    return interaction.reply({ ...builderPayload(entry), flags: MessageFlags.Ephemeral });
  },
};

module.exports = { embed, handleEmbedSelect, handleEmbedButton };
