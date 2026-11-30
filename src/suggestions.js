const store = require('./storage');

// Suggestions are stored per guild, keyed by the forum thread id, so the staff commands can look
// up the post they were run in. statusHistory keeps every status transition for staff reference.
function suggestionStore(guildId) {
  const guild = store.guild(guildId);
  guild.suggestions ??= {};
  return guild.suggestions;
}

function addSuggestion(guildId, threadId, data) {
  const all = suggestionStore(guildId);
  const createdAt = Date.now();
  all[threadId] = {
    status: 'open',
    createdAt,
    decidedBy: null,
    decidedAt: null,
    statusHistory: [{ from: null, to: 'open', staffId: null, note: null, at: createdAt }],
    ...data,
  };
  store.save();
  return all[threadId];
}

function getSuggestion(guildId, threadId) {
  return suggestionStore(guildId)[threadId] ?? null;
}

function setSuggestionStatus(guildId, threadId, status, staffId, note = null, details = null) {
  const suggestion = getSuggestion(guildId, threadId);
  if (!suggestion) return null;
  const now = Date.now();
  const previous = suggestion.status ?? 'open';
  suggestion.statusHistory ??= [{
    from: null,
    to: previous,
    staffId: suggestion.decidedBy ?? null,
    note: suggestion.note ?? null,
    at: suggestion.createdAt ?? now,
  }];
  suggestion.status = status;
  suggestion.decidedBy = staffId;
  suggestion.decidedAt = now;
  if (note !== null && note !== undefined) suggestion.note = note;
  if (details && typeof details === 'object') Object.assign(suggestion, details);
  suggestion.statusHistory.push({ from: previous, to: status, staffId, note, details, at: now });
  store.save();
  return suggestion;
}

function getSuggestionStats(guildId) {
  const suggestions = Object.values(suggestionStore(guildId));
  const terminal = new Set(['accepted', 'done', 'declined', 'duplicate']);
  const byStatus = {};
  let totalResolutionMs = 0;
  let resolved = 0;
  for (const suggestion of suggestions) {
    const status = suggestion.status ?? 'open';
    byStatus[status] = (byStatus[status] ?? 0) + 1;
    if (terminal.has(status) && suggestion.decidedAt && suggestion.createdAt) {
      totalResolutionMs += Math.max(0, suggestion.decidedAt - suggestion.createdAt);
      resolved += 1;
    }
  }
  return {
    total: suggestions.length,
    open: suggestions.filter((s) => ['open', 'in_progress', 'approved', 'waiting_for_review'].includes(s.status ?? 'open')).length,
    resolved,
    byStatus,
    averageResolutionMs: resolved ? Math.round(totalResolutionMs / resolved) : 0,
  };
}

function getSuggestionHistory(guildId, threadId) {
  return getSuggestion(guildId, threadId)?.statusHistory ?? [];
}

module.exports = { suggestionStore, addSuggestion, getSuggestion, setSuggestionStatus, getSuggestionHistory, getSuggestionStats };
