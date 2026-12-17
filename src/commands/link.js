const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const config = require('../config');
const { makeEmbed } = require('../utils');

// Core account-linking logic shared by the /link slash command and the -link text shortcut.
// Returns { ok: true, username, reward } or { ok: false, error }.
async function linkAccount(code, discordId, discordTag) {
  const apiUrl = `${config.siteUrl}/api/discord/link`;
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'Scoutbot/1.0',
  };
  if (config.discordBotSecret) {
    headers['Authorization'] = `Bearer ${config.discordBotSecret}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  try {
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        code,
        discordId,
        discordTag: discordTag || discordId.toString(),
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    const data = await res.json().catch(() => null);

    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error || `Request failed with status ${res.status}` };
    }

    return { ok: true, username: data.username, reward: data.reward || 0.25 };
  } catch (err) {
    clearTimeout(timer);
    console.error('[Scoutbot link error]', err);
    const isTimeout = err.name === 'AbortError';
    return { ok: false, error: isTimeout ? 'Connecting to ScoutCode timed out. Please try again in a moment.' : 'Could not reach the ScoutCode server. Please try again later.' };
  }
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('link')
    .setDescription('Link your Discord account to your ScoutCode account to earn $0.25')
    .addStringOption((option) =>
      option
        .setName('code')
        .setDescription('The 6-character linking code from your ScoutCode account')
        .setRequired(true)
    ),

  linkAccount,

  async execute(interaction) {
    const rawCode = interaction.options.getString('code', true).trim();
    if (!rawCode) {
      return interaction.reply({
        embeds: [makeEmbed('warn', 'Missing Code', 'Please provide a valid linking code from your ScoutCode account.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const result = await linkAccount(rawCode, interaction.user.id, interaction.user.tag || interaction.user.username);

    if (!result.ok) {
      const embed = makeEmbed('error', 'Account Linking Failed', result.error);
      return interaction.editReply({ embeds: [embed] });
    }

    const rewardFormatted = `$${Number(result.reward || 0.25).toFixed(2)}`;
    const embed = makeEmbed(
      'success',
      'Account Linked!',
      `Your Discord account has been successfully linked to ScoutCode account **${result.username}**.\n\n**${rewardFormatted}** has been added to your permanent balance!`
    );
    return interaction.editReply({ embeds: [embed] });
  },
};
