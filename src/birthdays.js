const { EmbedBuilder } = require('discord.js');
const store = require('./storage');

const CHECK_EVERY_MS = 60 * 60_000;

function birthdaysConfig(guildId) {
  const guild = store.guild(guildId);
  guild.birthdays ??= {};
  return guild;
}

function isValidDate(month, day) {
  if (!Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const test = new Date(Date.UTC(2024, month - 1, day));
  return test.getUTCMonth() === month - 1 && test.getUTCDate() === day;
}

function setBirthday(guildId, userId, month, day) {
  if (!isValidDate(month, day)) return null;
  const guild = birthdaysConfig(guildId);
  guild.birthdays[String(userId)] = { month, day };
  store.save();
  return guild.birthdays[String(userId)];
}

function removeBirthday(guildId, userId) {
  const guild = birthdaysConfig(guildId);
  if (!guild.birthdays[String(userId)]) return false;
  delete guild.birthdays[String(userId)];
  store.save();
  return true;
}

function daysUntil(month, day) {
  const now = new Date();
  const year = now.getUTCFullYear();
  let next = Date.UTC(year, month - 1, day);
  const today = Date.UTC(year, now.getUTCMonth(), now.getUTCDate());
  if (next < today) next = Date.UTC(year + 1, month - 1, day);
  return Math.round((next - today) / 86_400_000);
}

function listBirthdays(guildId) {
  const guild = birthdaysConfig(guildId);
  return Object.entries(guild.birthdays)
    .map(([userId, value]) => ({ userId, month: value.month, day: value.day, days: daysUntil(value.month, value.day) }))
    .sort((a, b) => a.days - b.days);
}

async function announce(client) {
  const today = new Date();
  const key = today.toISOString().slice(0, 10);
  const month = today.getUTCMonth() + 1;
  const day = today.getUTCDate();
  for (const guild of client.guilds.cache.values()) {
    const cfg = birthdaysConfig(guild.id);
    if (!cfg.birthdayChannelId || cfg.birthdayLastAnnounced === key) continue;
    const people = Object.entries(cfg.birthdays).filter(([, value]) => value.month === month && value.day === day);
    if (!people.length) continue;
    const channel = await guild.channels.fetch(cfg.birthdayChannelId).catch(() => null);
    if (!channel?.isTextBased()) continue;
    const embed = new EmbedBuilder()
      .setColor(0xffb454)
      .setTitle('Happy birthday!')
      .setDescription(`${people.map(([userId]) => `<@${userId}>`).join(', ')} — the whole server wishes you a great day!`)
      .setTimestamp();
    await channel.send({ embeds: [embed] }).catch(() => {});
    cfg.birthdayLastAnnounced = key;
    store.save();
  }
}

function register(client) {
  const tick = () => announce(client).catch((err) => console.error('Birthday announcement failed:', err.message));
  tick();
  setInterval(tick, CHECK_EVERY_MS);
}

module.exports = { register, setBirthday, removeBirthday, listBirthdays, birthdaysConfig, isValidDate };
