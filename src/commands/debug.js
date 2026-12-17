const { MessageFlags, SlashCommandBuilder } = require('discord.js');
const config = require('../config');
const budget = require('../budget');
const ai = require('../ai');
const loader = require('../loader');
const store = require('../storage');
const presence = require('../presence');
const { formatDuration, makeEmbed } = require('../utils');
const build = require('../build');

// Checks the token against GitHub live without revealing it, so a bad or incomplete value
// shows up directly in /debug instead of only in the logs.
async function githubTokenStatus(token) {
  if (!token) return 'not configured';
  const kind = token.startsWith('github_pat_') ? 'fine-grained' : token.startsWith('ghp_') ? 'classic' : 'unknown';
  const shape = `${kind}, ${token.length} chars`;
  try {
    const response = await fetch('https://api.github.com/user', {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': 'Scoutbot' },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      const user = await response.json().catch(() => null);
      const scopes = response.headers.get('x-oauth-scopes');
      return `configured (${shape}) · GitHub 200${user?.login ? ` @${user.login}` : ''}${scopes ? ` · scopes: ${scopes || 'none'}` : ' · no scopes header (fine-grained)'}`;
    }
    const text = await response.text().catch(() => '');
    let reason = text.slice(0, 80);
    try {
      reason = JSON.parse(text).message || reason;
    } catch {}
    return `configured (${shape}) · GitHub ${response.status}${reason ? ` ${reason}` : ''}`;
  } catch (err) {
    return `configured (${shape}) · GitHub check failed: ${err.message}`;
  }
}

module.exports = {
  ownerOnly: true,
  data: new SlashCommandBuilder().setName('debug').setDescription('Show safe bot diagnostics (bot owner only)'),

  async execute(interaction) {
    // Acknowledge first: the live GitHub check can take longer than Discord's 3s window.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const memory = process.memoryUsage();
    const status = budget.status();
    const github = await githubTokenStatus(config.githubToken);
    const embed = makeEmbed('info', 'ScoutBot diagnostics', 'Sensitive values are intentionally hidden.')
      .addFields(
        { name: 'Build', value: build.label(), inline: true },
        { name: 'Owner ID', value: config.owner.id, inline: true },
        { name: 'Commands', value: String(loader.commandCount()), inline: true },
        { name: 'Uptime', value: formatDuration(process.uptime() * 1000), inline: true },
        { name: 'Node', value: process.version, inline: true },
        { name: 'Memory', value: `${(memory.rss / 1024 / 1024).toFixed(1)} MB`, inline: true },
        { name: 'Presence', value: interaction.client.user?.presence?.status ?? presence.configured(), inline: true },
        { name: 'Chat endpoint', value: config.ai.baseUrl, inline: false },
        { name: 'Image endpoint', value: `${config.ai.imageBaseUrl}${config.ai.imageEndpoint}`, inline: false },
        { name: 'Configured model', value: config.ai.model, inline: true },
        { name: 'Provider model', value: ai.lastModel() ?? 'not used yet', inline: true },
        { name: 'Fallback', value: config.ai.fallbackModel, inline: true },
        { name: 'AI key', value: config.ai.apiKey ? 'configured' : 'missing', inline: true },
        { name: 'GitHub token', value: github, inline: false },
        { name: 'Image key', value: config.ai.imageApiKey ? 'configured' : 'missing', inline: true },
        { name: 'Counters', value: `${status.callsToday} calls, ${status.imageCallsToday} images, ${status.tokensToday.toLocaleString('en-US')} tokens today`, inline: false },
        { name: 'Store', value: `${Object.keys(store.data.guilds).length} guild records, ${Object.keys(store.data.users).length} users`, inline: false },
      );
    return interaction.editReply({ embeds: [embed] });
  },
};
