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
const { fail, hasPerm, makeEmbed, sendLog, truncate } = require('../utils');

const MAX_CHANNELS = 25;
const SEND_DELAY_MS = 350;
const BUILDER_TTL_MS = 15 * 60_000;

const EMBED_COLORS = {
  blurple: 0x5865f2,
  green: 0x57f287,
  yellow: 0xfee75c,
  red: 0xed4245,
  purple: 0x9b59b6,
  gray: 0x99aab5,
};

// Builders in progress, keyed by a short token that is also part of the component customIds.
// A restart drops them: the bot answers "expired" and the moderator runs /broadcast again.
const pending = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function prune() {
  const now = Date.now();
  for (const [token, entry] of pending) {
    if (now - entry.at > BUILDER_TTL_MS) pending.delete(token);
  }
}

// Text and announcement channels the bot can actually post in, in sidebar order.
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
    .setColor(EMBED_COLORS[entry.color] ?? EMBED_COLORS.blurple)
    .setDescription(entry.text)
    .setFooter({ text: `Announcement${entry.authorName ? ` by ${entry.authorName}` : ''}` })
    .setTimestamp();
  if (entry.title) embed.setTitle(truncate(entry.title, 256));
  return embed;
}

// The ephemeral builder: the embed previewed as members will see it, the channel picker and the
// Send / Cancel buttons. Nothing is sent until Send is pressed.
function builderPayload(entry) {
  const channels = sendableChannels(entry.guild);
  const rows = [];

  if (!channels.size) {
    return {
      content: 'I cannot find a text channel I am allowed to post in on this server.',
      embeds: [],
      components: [],
    };
  }

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`broadcast:channels:${entry.token}`)
    .setPlaceholder('Pick the channels to announce in')
    .setMinValues(1)
    .setMaxValues(Math.min(MAX_CHANNELS, channels.size))
    .addOptions(
      channels
        .first(MAX_CHANNELS)
        .map((channel) => ({
          label: truncate(`#${channel.name}`, 100),
          value: channel.id,
          description: truncate(channel.parent?.name ? `in ${channel.parent.name}` : 'Text channel', 100),
          default: entry.channelIds.includes(channel.id),
        })),
    );
  rows.push(new ActionRowBuilder().addComponents(menu));

  const count = entry.channelIds.length;
  rows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`broadcast:send:${entry.token}`)
        .setLabel(count ? `Send to ${count} channel${count === 1 ? '' : 's'}` : 'Send')
        .setStyle(ButtonStyle.Success)
        .setDisabled(count === 0),
      new ButtonBuilder()
        .setCustomId(`broadcast:cancel:${entry.token}`)
        .setLabel('Cancel')
        .setStyle(ButtonStyle.Secondary),
    ),
  );

  const note = channels.size > MAX_CHANNELS
    ? ` Only the first ${MAX_CHANNELS} channels are listed; use the channels option of /broadcast for the others.`
    : '';
  const content = count
    ? `Preview — nothing has been sent yet. Selected: **${count}** channel${count === 1 ? '' : 's'}.${note}`
    : 'Preview — nothing has been sent yet. Pick the channels below, then press Send.';
  return {
    content,
    embeds: [buildEmbed(entry)],
    components: rows,
  };
}

function expiredPayload() {
  return {
    content: 'This broadcast builder expired. Run /broadcast again.',
    embeds: [],
    components: [],
  };
}

// Who may touch a given builder: the moderator who opened it, or anyone with Administrator if the
// original author left the builder open.
function mayManage(interaction, entry) {
  if (interaction.user.id === entry.userId) return true;
  return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.Administrator));
}

async function handleBroadcastSelect(interaction) {
  prune();
  const entry = pending.get(interaction.customId.split(':')[2]);
  if (!entry) return interaction.update(expiredPayload());
  if (!mayManage(interaction, entry)) {
    return interaction.reply({ content: 'This broadcast belongs to someone else. Run /broadcast yourself.', flags: MessageFlags.Ephemeral });
  }
  entry.channelIds = interaction.values.slice(0, MAX_CHANNELS);
  entry.at = Date.now();
  return interaction.update(builderPayload(entry));
}

async function runBroadcast(interaction, entry) {
  const guild = entry.guild;
  const channels = sendableChannels(guild);
  const targets = entry.channelIds
    .map((id) => channels.get(id))
    .filter(Boolean);
  if (!targets.length) {
    pending.delete(entry.token);
    return interaction.editReply({
      embeds: [makeEmbed('error', 'Nothing sent', 'None of the selected channels can receive the announcement anymore.')],
    });
  }

  await interaction.deferUpdate();
  const embed = buildEmbed(entry);
  const sent = [];
  const failed = [];
  for (let index = 0; index < targets.length; index += 1) {
    if (index > 0) await sleep(SEND_DELAY_MS);
    const channel = targets[index];
    try {
      await channel.send({ embeds: [embed] });
      sent.push(channel);
    } catch {
      failed.push(channel);
    }
  }
  pending.delete(entry.token);

  if (sent.length) {
    await sendLog(guild, {
      embeds: [
        makeEmbed(
          'info',
          'Broadcast sent',
          `**To:** ${sent.map((channel) => `${channel}`).join(', ')}\n**By:** <@${interaction.user.id}>\n**Title:** ${entry.title || '(none)'}\n**Message:** ${truncate(entry.text, 300)}`,
        ),
      ],
    }).catch(() => {});
  }

  const lines = [`Sent to **${sent.length}** channel${sent.length === 1 ? '' : 's'}.`];
  if (failed.length) lines.push(`Failed in **${failed.length}**: ${failed.map((channel) => `${channel}`).join(', ')}.`);
  const skipped = entry.channelIds.length - targets.length;
  if (skipped > 0) lines.push(`${skipped} selected channel(s) could not be used.`);
  return interaction.editReply({
    content: '',
    embeds: [makeEmbed(failed.length ? 'warn' : 'success', 'Broadcast complete', lines.join('\n'))],
    components: [],
  });
}

async function handleBroadcastButton(interaction) {
  prune();
  const [, action, token] = interaction.customId.split(':');
  const entry = pending.get(token);
  if (!entry) return interaction.update(expiredPayload());
  if (!mayManage(interaction, entry)) {
    return interaction.reply({ content: 'This broadcast belongs to someone else. Run /broadcast yourself.', flags: MessageFlags.Ephemeral });
  }

  if (action === 'cancel') {
    pending.delete(token);
    return interaction.update({ content: 'Broadcast cancelled. Nothing was sent.', embeds: [], components: [] });
  }
  if (action !== 'send') return undefined;
  if (!entry.channelIds.length) {
    return interaction.reply({ content: 'Pick at least one channel first.', flags: MessageFlags.Ephemeral });
  }
  return runBroadcast(interaction, entry);
}

// /broadcast: compose the announcement with the options, then pick channels in the ephemeral
// builder and confirm. Ids passed to the channels option preselect the picker.
const broadcast = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName('broadcast')
    .setDescription('Send an announcement to several channels, with a preview before it goes out')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption((option) =>
      option
        .setName('text')
        .setDescription('Announcement text (markdown allowed, max 2000 characters)')
        .setRequired(true)
        .setMaxLength(2000),
    )
    .addStringOption((option) =>
      option.setName('title').setDescription('Embed title (optional, max 256 characters)').setMaxLength(256),
    )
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
        ),
    )
    .addStringOption((option) =>
      option
        .setName('channels')
        .setDescription('Channel ids to preselect, separated by commas (optional)')
        .setMaxLength(600),
    ),

  async execute(interaction) {
    if (!hasPerm(interaction, PermissionFlagsBits.Administrator)) {
      return fail(interaction, 'You need the Administrator permission to do this.');
    }

    const guild = interaction.guild;
    const channels = sendableChannels(guild);
    if (!channels.size) {
      return fail(interaction, 'I cannot post in any text channel of this server. Check my Send Messages permission.');
    }

    const rawIds = (interaction.options.getString('channels') ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => /^\d{17,20}$/.test(id) && channels.has(id));

    prune();
    const token = Math.random().toString(36).slice(2, 10);
    const entry = {
      token,
      userId: interaction.user.id,
      authorName: interaction.user.username,
      guild,
      title: (interaction.options.getString('title') ?? '').trim(),
      text: interaction.options.getString('text', true),
      color: interaction.options.getString('color') ?? 'blurple',
      channelIds: [...new Set(rawIds)].slice(0, MAX_CHANNELS),
      at: Date.now(),
    };
    pending.set(token, entry);

    const payload = builderPayload(entry);
    return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
  },
};

module.exports = { broadcast, handleBroadcastSelect, handleBroadcastButton };
