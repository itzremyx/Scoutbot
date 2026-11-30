const { ChannelType, Events } = require('discord.js');
const config = require('./config');
const { makeEmbed } = require('./utils');

// Tags /mark can apply on the suggestion forum; created automatically if missing.
const MARK_TAGS = ['Done', 'In Progress', 'Approved', 'Waiting for Review', 'Declined'];
const MARK_EMOJIS = {
  Done: '✅',
  'In Progress': '🔄',
  Approved: '⭐',
  'Waiting for Review': '⏳',
  Declined: '❌',
};

async function ensureMarkTags(forum) {
  const existing = new Map(forum.availableTags.map((t) => [t.name.toLowerCase(), t]));
  const tags = [...existing.values()];
  for (const name of MARK_TAGS) {
    if (!existing.has(name.toLowerCase())) {
      tags.push({ name, moderated: false, emoji: MARK_EMOJIS[name] });
    }
  }
  await forum.setAvailableTags(tags, 'Add /mark priority tags').catch(() => {});
  return new Map(forum.availableTags.map((t) => [t.name.toLowerCase(), t.id]));
}

// Post the info embed in a new suggestion-forum thread so members know how to vote and staff how to
// set the priority tag with /mark.
function register(client) {
  client.on(Events.ThreadCreate, async (thread) => {
    try {
      if (!thread.parent || thread.parent.type !== ChannelType.GuildForum) return;
      if (!config.suggestionChannelId || thread.parent.id !== config.suggestionChannelId) return;

      await ensureMarkTags(thread.parent);

      const embed = makeEmbed(
        'info',
        'Like this idea?',
        'Vote with 👍 or 👎 on the first message.\n\nStaff: `/mark` inside this post (Done · In Progress · Approved · Waiting for Review · Declined)',
      );
      await thread.send({ embeds: [embed] }).catch(() => {});
    } catch (err) {
      console.error('mark thread-create embed failed:', err.message);
    }
  });
}

module.exports = { register };
