const store = require('./storage');

function notesConfig(guildId) {
  const guild = store.guild(guildId);
  guild.notes ??= {};
  guild.nextNoteId ??= 1;
  return guild;
}

function addNote(guildId, { userId, text, authorId }) {
  const guild = notesConfig(guildId);
  const note = { id: guild.nextNoteId++, text: String(text).slice(0, 1000), authorId: authorId ? String(authorId) : null, at: Date.now() };
  (guild.notes[String(userId)] ??= []).push(note);
  store.save();
  return note;
}

function listNotes(guildId, userId) {
  return (notesConfig(guildId).notes[String(userId)] ?? []).slice().sort((a, b) => b.at - a.at);
}

function removeNote(guildId, userId, noteId) {
  const guild = notesConfig(guildId);
  const list = guild.notes[String(userId)] ?? [];
  const index = list.findIndex((note) => note.id === noteId);
  if (index === -1) return null;
  const [removed] = list.splice(index, 1);
  if (!list.length) delete guild.notes[String(userId)];
  store.save();
  return removed;
}

function noteCount(guildId, userId) {
  return (notesConfig(guildId).notes[String(userId)] ?? []).length;
}

function allNotes(guildId) {
  return notesConfig(guildId).notes;
}

module.exports = { addNote, listNotes, removeNote, noteCount, allNotes };
