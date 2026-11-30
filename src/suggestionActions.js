const active = new Set();

function key(guildId, threadId) {
  return `${guildId}:${threadId}`;
}

function begin(guildId, threadId) {
  const actionKey = key(guildId, threadId);
  if (active.has(actionKey)) return false;
  active.add(actionKey);
  return true;
}

function end(guildId, threadId) {
  active.delete(key(guildId, threadId));
}

module.exports = { begin, end };
