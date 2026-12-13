const { Events } = require('discord.js');
const store = require('./storage');
const { truncate } = require('./utils');

function countingConfig(guildId) {
  const guild = store.guild(guildId);
  guild.counting ??= { channelId: null, count: 0, lastUserId: null };
  return guild.counting;
}

async function onMessage(message) {
  if (message.author?.bot) return;
  if (!message.guild) return;
  const cfg = countingConfig(message.guild.id);
  if (!cfg.channelId || message.channel.id !== cfg.channelId) return;

  const raw = message.content.trim();
  const value = /^\d+$/.test(raw) ? Number(raw) : null;
  const expected = (cfg.count ?? 0) + 1;

  if (value === expected && message.author.id !== cfg.lastUserId) {
    cfg.count = expected;
    cfg.lastUserId = message.author.id;
    store.save();
    await message.react('✅').catch(() => {});
    return;
  }

  cfg.count = 0;
  cfg.lastUserId = null;
  store.save();
  await message.react('❌').catch(() => {});
  const notice = await message
    .reply({ content: truncate(`Wrong number, ${message.author}. The count restarted at **1**.`, 2000) })
    .catch(() => null);
  if (notice) setTimeout(() => notice.delete().catch(() => {}), 5000);
}

function register(client) {
  client.on(Events.MessageCreate, (message) => onMessage(message).catch((err) => console.error('Counting failed:', err.message)));
}

module.exports = { register, countingConfig };
