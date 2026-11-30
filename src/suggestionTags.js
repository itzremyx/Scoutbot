const MARK_TAGS = ['Done', 'In Progress', 'Approved', 'Waiting for Review', 'Declined', 'Duplicate'];

const MARK_EMOJIS = {
  Done: '\u2705',
  'In Progress': '\ud83d\udd04',
  Approved: '\u2b50',
  'Waiting for Review': '\u23f3',
  Declined: '\u274c',
  Duplicate: '\ud83d\udd01',
};

function tagPayload(tag, emoji) {
  if (emoji) {
    return { id: tag.id, name: tag.name, moderated: Boolean(tag.moderated), emoji };
  }
  return tag;
}

async function ensureMarkTags(forum) {
  if (!forum?.availableTags) return new Map();

  const existing = new Map(forum.availableTags.map((tag) => [tag.name.toLowerCase(), tag]));
  const tags = forum.availableTags.map((tag) => {
    const statusName = MARK_TAGS.find((name) => name.toLowerCase() === tag.name.toLowerCase());
    return statusName ? tagPayload(tag, MARK_EMOJIS[statusName]) : tag;
  });

  for (const name of MARK_TAGS) {
    if (!existing.has(name.toLowerCase())) {
      tags.push({ name, moderated: false, emoji: MARK_EMOJIS[name] });
    }
  }

  try {
    await forum.setAvailableTags(tags, 'Synchronize suggestion status tags');
  } catch (err) {
    console.error('Suggestion tag sync failed:', err.message);
  }

  return new Map((forum.availableTags ?? []).map((tag) => [tag.name.toLowerCase(), tag.id]));
}

async function applyStatusTag(thread, tagName) {
  const tags = await ensureMarkTags(thread?.parent);
  const tagId = tags.get(tagName.toLowerCase());
  if (!tagId) return false;

  try {
    await thread.setAppliedTags([tagId], `${tagName} status tag`);
    return true;
  } catch (err) {
    console.error('Suggestion status tag failed:', err.message);
    return false;
  }
}

module.exports = { MARK_TAGS, MARK_EMOJIS, ensureMarkTags, applyStatusTag };
