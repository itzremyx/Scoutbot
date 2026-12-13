const { ChannelType, EmbedBuilder, Events } = require('discord.js');
const store = require('./storage');
const { truncate } = require('./utils');

const STAR = '⭐';

function starboardConfig(guildId) {
  const guild = store.guild(guildId);
  guild.starboard ??= { channelId: null, threshold: 3, posts: {} };
  guild.starboard.posts ??= {};
  return guild.starboard;
}

function isStar(emoji) {
  return emoji?.name === STAR;
}

function starCount(message) {
  const reaction = message.reactions?.cache?.get(STAR);
  return reaction?.count ?? 0;
}

function buildBoardEmbed(message) {
  const embed = new EmbedBuilder()
    .setColor(0xfee75c)
    .setAuthor({ name: message.author?.tag ?? 'Unknown', iconURL: message.author?.displayAvatarURL?.() ?? undefined })
    .setDescription(truncate(message.content || '*(no text)*', 4000))
    .addFields({ name: 'Source', value: `[Jump to message](${message.url})` })
    .setTimestamp(message.createdTimestamp ?? Date.now());
  if (message.attachments?.size) {
    const image = [...message.attachments.values()].find((item) => item.contentType?.startsWith('image/'));
    if (image) embed.setImage(image.url);
  }
  return embed;
}

async function onReactionAdd(reaction, user) {
  if (user?.bot) return;
  if (reaction.partial) await reaction.fetch().catch(() => {});
  if (reaction.message.partial) await reaction.message.fetch().catch(() => {});
  const message = reaction.message;
  if (!message.guild || !isStar(reaction.emoji)) return;

  const cfg = starboardConfig(message.guild.id);
  if (!cfg.channelId) return;
  if (message.channel.id === cfg.channelId) return;
  if (message.author?.bot) return;
  if (cfg.posts[message.id]) return;

  if (starCount(message) < cfg.threshold) return;
  const channel = await message.guild.channels.fetch(cfg.channelId).catch(() => null);
  if (!channel || channel.type !== ChannelType.GuildText) return;

  const posted = await channel.send({ content: `${STAR} **${starCount(message)}** • <#${message.channel.id}>`, embeds: [buildBoardEmbed(message)] }).catch(() => null);
  if (!posted) return;
  cfg.posts[message.id] = posted.id;
  store.save();
}

async function onReactionRemove(reaction) {
  if (reaction.partial) await reaction.fetch().catch(() => {});
  if (reaction.message.partial) await reaction.message.fetch().catch(() => {});
  const message = reaction.message;
  if (!message.guild || !isStar(reaction.emoji)) return;

  const cfg = starboardConfig(message.guild.id);
  const postId = cfg.posts[message.id];
  if (!postId) return;
  if (starCount(message) >= cfg.threshold) return;

  const channel = await message.guild.channels.fetch(cfg.channelId).catch(() => null);
  if (channel) {
    const post = await channel.messages.fetch(postId).catch(() => null);
    if (post) await post.delete().catch(() => {});
  }
  delete cfg.posts[message.id];
  store.save();
}

function register(client) {
  client.on(Events.MessageReactionAdd, (reaction, user) => onReactionAdd(reaction, user).catch((err) => console.error('Starboard add failed:', err.message)));
  client.on(Events.MessageReactionRemove, (reaction) => onReactionRemove(reaction).catch((err) => console.error('Starboard remove failed:', err.message)));
}

module.exports = { register, starboardConfig, STAR };
