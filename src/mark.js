const { ChannelType, Events } = require('discord.js');
const config = require('./config');
const { makeEmbed } = require('./utils');
const { ensureMarkTags } = require('./suggestionTags');

async function syncSuggestionForum(client) {
  if (!config.suggestionChannelId) return false;
  const forum = await client.channels.fetch(config.suggestionChannelId).catch(() => null);
  if (!forum || forum.type !== ChannelType.GuildForum) {
    console.error('Suggestion tag sync skipped: configured channel is not a forum.');
    return false;
  }
  await ensureMarkTags(forum);
  return true;
}

function register(client) {
  // Keep the forum tags and their emojis correct after every restart, even if no new suggestion
  // is created and nobody uses /mark.
  client.once(Events.ClientReady, () => syncSuggestionForum(client).catch((err) => {
    console.error('Suggestion startup tag sync failed:', err.message);
  }));

  client.on(Events.ThreadCreate, async (thread) => {
    try {
      if (!thread.parent || thread.parent.type !== ChannelType.GuildForum) return;
      if (!config.suggestionChannelId || thread.parent.id !== config.suggestionChannelId) return;

      await ensureMarkTags(thread.parent);
      const embed = makeEmbed(
        'info',
        'Suggestion status',
        'Staff: use `/mark done`, `/mark duplicate`, `/mark declined`, `/mark reopen`, or another `/mark` status inside this post.',
      );
      await thread.send({ embeds: [embed] }).catch(() => {});
    } catch (err) {
      console.error('mark thread-create embed failed:', err.message);
    }
  });
}

module.exports = { register, syncSuggestionForum };
