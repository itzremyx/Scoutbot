const { makeEmbed } = require('./utils');

const LABELS = {
  open: 'In Progress',
  in_progress: 'In Progress',
  approved: 'Approved',
  waiting_for_review: 'Waiting for Review',
  accepted: 'Done',
  done: 'Done',
  declined: 'Declined',
  duplicate: 'Duplicate',
};

async function notifySuggestionAuthor(client, suggestion, thread, status, note = null, extra = '') {
  if (!suggestion?.authorId) return false;
  const author = await client.users.fetch(suggestion.authorId).catch(() => null);
  if (!author) return false;
  const label = LABELS[status] ?? status;
  const reason = note ? `\n**Reason:** ${note}` : '';
  const link = thread?.url ?? `https://discord.com/channels/${thread?.guildId ?? thread?.guild?.id}/${thread?.id}`;
  await author.send({
    embeds: [makeEmbed('info', `Suggestion update: ${label}`, `**Suggestion:** [${suggestion.title ?? thread?.name ?? 'Open post'}](${link})\n**New status:** ${label}${reason}${extra ? `\n${extra}` : ''}`)],
  }).catch(() => {});
  return true;
}

module.exports = { LABELS, notifySuggestionAuthor };
