const { test } = require('node:test');
const assert = require('node:assert');
const store = require('../src/storage');
const kb = require('../src/commands/kb');

const GUILD = 'kb-test-guild';

function reset() {
  store.data.guilds = {};
}

function makeInteraction({ sub, name, content, title, allow = true }) {
  const interaction = {
    guild: { id: GUILD },
    user: { id: 'user-1' },
    memberPermissions: { has: () => allow },
    options: {
      getSubcommand: () => sub,
      getString: (key, required) => {
        if (key === 'name') return name ?? null;
        if (key === 'content') return content ?? null;
        if (key === 'title') return title ?? null;
        assert.fail(`unexpected option ${key} (required=${required})`);
      },
      getFocused: () => '',
    },
    reply: async (payload) => {
      interaction.lastReply = payload;
    },
  };
  return interaction;
}

function replyText(interaction) {
  const embed = interaction.lastReply.embeds[0];
  return `${embed.data.title ?? ''} ${embed.data.description ?? ''}`;
}

test('kb add, list, show, edit and remove manage entries', async () => {
  reset();

  let interaction = makeInteraction({ sub: 'add', name: 'Welcome Message', content: 'Read #rules first.' });
  await kb.execute(interaction);
  assert.match(replyText(interaction), /Knowledge entry saved/);
  assert.ok(store.kbStore(GUILD)['welcome-message']);

  interaction = makeInteraction({ sub: 'list' });
  await kb.execute(interaction);
  assert.match(replyText(interaction), /welcome-message/);

  interaction = makeInteraction({ sub: 'show', name: 'welcome-message' });
  await kb.execute(interaction);
  assert.match(replyText(interaction), /Read #rules first\./);

  interaction = makeInteraction({ sub: 'edit', name: 'welcome-message', content: 'Read #rules and #faq.' });
  await kb.execute(interaction);
  assert.match(replyText(interaction), /updated/);
  assert.match(store.kbStore(GUILD)['welcome-message'].content, /#faq/);

  interaction = makeInteraction({ sub: 'remove', name: 'welcome-message' });
  await kb.execute(interaction);
  assert.match(replyText(interaction), /removed/);
  assert.strictEqual(store.kbStore(GUILD)['welcome-message'], undefined);
});

test('kb rejects duplicates and unknown entries', async () => {
  reset();
  store.kbStore(GUILD).rules = { title: 'Rules', content: 'Be nice.' };

  const duplicate = makeInteraction({ sub: 'add', name: 'rules', content: 'Another' });
  await kb.execute(duplicate);
  assert.match(replyText(duplicate), /already exists/);

  const missing = makeInteraction({ sub: 'edit', name: 'nope', content: 'x' });
  await kb.execute(missing);
  assert.match(replyText(missing), /no entry named/);
});

test('kb requires Manage Server for write operations only', async () => {
  reset();
  store.kbStore(GUILD).rules = { title: 'Rules', content: 'Be nice.' };

  const add = makeInteraction({ sub: 'add', name: 'secret', content: 'x', allow: false });
  await kb.execute(add);
  assert.match(replyText(add), /Manage Server/);
  assert.strictEqual(store.kbStore(GUILD).secret, undefined);

  const list = makeInteraction({ sub: 'list', allow: false });
  await kb.execute(list);
  assert.match(replyText(list), /rules/);
});

test('kb edit can retitle an entry without changing its key', async () => {
  reset();

  let interaction = makeInteraction({ sub: 'add', name: 'hello world', content: 'Hi there.' });
  await kb.execute(interaction);
  assert.strictEqual(store.kbStore(GUILD)['hello-world'].title, 'hello world');

  interaction = makeInteraction({ sub: 'edit', name: 'hello-world', content: 'Hi there.', title: 'Hello World' });
  await kb.execute(interaction);
  assert.strictEqual(store.kbStore(GUILD)['hello-world'].title, 'Hello World');
  assert.match(store.kbStore(GUILD)['hello-world'].content, /Hi there/);

  // Editing without a title keeps the current display title instead of resetting it to the key.
  interaction = makeInteraction({ sub: 'edit', name: 'hello-world', content: 'Second text.' });
  await kb.execute(interaction);
  assert.strictEqual(store.kbStore(GUILD)['hello-world'].title, 'Hello World');
});

test('kb caps the number of entries per server', async () => {
  reset();
  const entries = store.kbStore(GUILD);
  for (let i = 0; i < 50; i++) entries[`entry-${i}`] = { title: `Entry ${i}`, content: 'x' };

  const interaction = makeInteraction({ sub: 'add', name: 'overflow', content: 'x' });
  await kb.execute(interaction);
  assert.match(replyText(interaction), /already has 50 knowledge entries/);
});

test('kb autocomplete returns matching entry names', async () => {
  reset();
  const entries = store.kbStore(GUILD);
  entries['welcome-message'] = { title: 'Welcome Message', content: 'Hello!' };
  entries.rules = { title: 'Server Rules', content: 'Be nice.' };

  const interaction = {
    guild: { id: GUILD },
    options: { getFocused: () => 'wel' },
    respond: async (choices) => {
      interaction.choices = choices;
    },
  };
  await kb.autocomplete(interaction);
  assert.deepStrictEqual(interaction.choices, [{ name: 'Welcome Message', value: 'welcome-message' }]);
});