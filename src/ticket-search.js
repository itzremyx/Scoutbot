const fs = require('fs');
const path = require('path');
const config = require('./config');

const MAX_RESULTS = 25;

// Reads every transcript sidecar (.json metadata) and structured messages file in the
// transcript directory. Sidecars written by saveTranscript carry type, opener and dates;
// older transcripts only have the plain-text header, so search falls back to text matching.
function loadTranscripts() {
  let files = [];
  try {
    files = fs.readdirSync(config.transcriptDir);
  } catch {
    return [];
  }

  const metas = files.filter((name) => name.endsWith('.json') && !name.endsWith('.messages.json'));
  const results = [];
  for (const metaName of metas) {
    const base = metaName.replace(/\.json$/, '');
    let meta = null;
    try {
      meta = JSON.parse(fs.readFileSync(path.join(config.transcriptDir, metaName), 'utf8'));
    } catch {
      continue;
    }
    results.push({
      name: meta.name ?? `${base}.txt`,
      meta,
      messagesPath: path.join(config.transcriptDir, `${base}.messages.json`),
      textPath: path.join(config.transcriptDir, `${base}.txt`),
    });
  }
  return results;
}

// Searches transcripts by free-text keyword, by ticket opener, and/or by type.
// Matching is case-insensitive over the structured message text when available.
function searchTranscripts({ keyword = null, userId = null, type = null, limit = MAX_RESULTS } = {}) {
  const needle = keyword?.trim().toLowerCase() || null;
  const transcripts = loadTranscripts();
  const hits = [];

  for (const entry of transcripts) {
    const { meta } = entry;
    if (type && meta.type !== type) continue;
    if (userId && String(meta.userId) !== String(userId)) continue;

    if (!needle) {
      hits.push({ ...entry, snippet: null, matches: 0 });
      continue;
    }

    let messages = null;
    try {
      messages = JSON.parse(fs.readFileSync(entry.messagesPath, 'utf8'));
    } catch {
      messages = null;
    }

    let matches = 0;
    let snippet = null;
    if (Array.isArray(messages)) {
      for (const message of messages) {
        const text = message?.text ?? '';
        if (!text) continue;
        const index = text.toLowerCase().indexOf(needle);
        if (index === -1) continue;
        matches += 1;
        if (!snippet) {
          const start = Math.max(0, index - 60);
          const end = Math.min(text.length, index + needle.length + 90);
          snippet = `${message.author ?? 'unknown'}: ${text.slice(start, end).replace(/\s+/g, ' ').trim()}`;
        }
      }
    } else {
      // Fallback for transcripts saved before the structured sidecar existed.
      let text = '';
      try {
        text = fs.readFileSync(entry.textPath, 'utf8');
      } catch {
        text = '';
      }
      const lower = text.toLowerCase();
      let index = lower.indexOf(needle);
      while (index !== -1) {
        matches += 1;
        if (!snippet) {
          const start = Math.max(0, index - 60);
          const end = Math.min(text.length, index + needle.length + 90);
          snippet = text.slice(start, end).replace(/\s+/g, ' ').trim();
        }
        index = lower.indexOf(needle, index + needle.length);
      }
    }

    if (matches > 0) hits.push({ ...entry, snippet, matches });
  }

  return hits
    .sort((a, b) => (b.matches || 0) - (a.matches || 0) || (b.meta.closedAt ?? 0) - (a.meta.closedAt ?? 0))
    .slice(0, limit);
}

module.exports = { searchTranscripts, loadTranscripts, MAX_RESULTS };
