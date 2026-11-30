'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// Knowledge lists slash commands as hardcoded strings; they must stay in sync with the real
// command files in src/commands/*.js so the bot never tells users about a command that does not
// exist (or hides one that does).
function listRegisteredCommands() {
  const dir = path.join(__dirname, '..', 'src', 'commands');
  const names = [];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    const m = require(path.join(dir, f));
    const datas = m.data ? [m.data] : Object.values(m).filter((v) => v && v.data).map((v) => v.data);
    for (const d of datas) {
      const list = Array.isArray(d) ? d : [d];
      for (const item of list) names.push(item.name);
    }
  }
  return names.sort();
}

function listDocumentedCommands() {
  const k = require('../src/knowledge');
  const list = k.SCOUTCODE;
  const start = list.findIndex((l) => l.includes('--- ScoutCode slash commands'));
  const known = new Set();
  for (let i = start + 1; i < list.length && /^[a-z0-9-]+: /.test(list[i]); i++) {
    known.add(list[i].split(':')[0]);
  }
  return [...known].sort();
}

test('every documented slash command has a command file', () => {
  const registered = listRegisteredCommands();
  const documented = listDocumentedCommands();
  const missing = documented.filter((n) => !registered.includes(n));
  assert.deepStrictEqual(
    missing,
    [],
    `documented commands without a command file: ${missing.join(', ')}`,
  );
});

test('every registered command is documented', () => {
  const registered = listRegisteredCommands();
  const documented = listDocumentedCommands();
  const undocumented = registered.filter((n) => !documented.includes(n));
  assert.deepStrictEqual(
    undocumented,
    [],
    `commands missing from knowledge.js: ${undocumented.join(', ')}`,
  );
});
