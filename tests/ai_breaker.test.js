const { test } = require('node:test');
const assert = require('node:assert');

// Use a temp store so tests don't touch the real data.
process.env.SCOUT_DATA_FILE = './tmp/_ai_breaker_store.json';
const fs = require('fs');
fs.mkdirSync('./tmp', { recursive: true });
try { fs.unlinkSync('./tmp/_ai_breaker_store.json'); } catch {}

// Stub config values that budget.js and ai.js read at require-time.
process.env.AI_API_KEY = 'test-key';
process.env.AI_MODEL = 'primary-model';
process.env.AI_MODEL_FALLBACK = 'fallback-model';
process.env.AI_VISION_MODEL = 'vision-model';
process.env.AI_COOLDOWN_SECONDS = '0';
process.env.AI_DAILY_TOKEN_LIMIT = '1000000';

// Load modules AFTER env is set.
const budget = require('../src/budget');
const ai = require('../src/ai');

function isChatRequest(body) {
  return body.messages.some((message) => {
    if (message.role !== 'user') return false;
    const content = Array.isArray(message.content) ? message.content[0]?.text : message.content;
    return typeof content === 'string' && content.startsWith('Bob: ');
  });
}

// Helper to reset the breaker state between tests.
function resetBreaker() {
  const store = require('../src/storage');
  store.data.breaker = { open: false, failures: 0, openedAt: null, lastFailureAt: null, closedAt: null };
  store.save();
}

// Test 1: breaker open → fallback used, no degraded note ever shown
test('chat with breaker open uses fallback without degraded note', async () => {
  resetBreaker();
  // Force breaker open
  budget.recordFailure(); budget.recordFailure(); budget.recordFailure();
  assert.ok(budget.isBreakerOpen(), 'breaker should be open');

  const calls = [];
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (isChatRequest(body)) calls.push(body.model);
    // Only fallback model should ever be called because breaker is open
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        model: body.model,
        choices: [{ message: { content: 'Fallback answer.' } }],
        usage: { total_tokens: 10 },
      }),
    };
  };

  const answer = await ai.chat({
    channelId: 'c1', guildId: 'g1', botName: 'Scout', userId: 'u1', speaker: 'Bob',
    question: 'hello', onProgress: () => {}
  });

  // The breaker-open path: primary is skipped entirely
  assert.deepStrictEqual(calls, ['fallback-model'], 'only fallback model should be called');
  // The answer is the fallback's answer, plain — never a degraded footnote.
  assert.strictEqual(answer, 'Fallback answer.', 'answer should be the fallback answer with no note');
  assert.ok(!answer.includes('Degraded answer'), 'no degraded footnote');
  assert.ok(!answer.includes('temporarily offline'), 'no breaker explanation');
});

// Test 2: primary fails (500) → fallback answers, no degraded note
test('chat with primary 500 falls back without degraded note', async () => {
  resetBreaker();
  const calls = [];
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (isChatRequest(body)) calls.push(body.model);
    if (body.model === 'primary-model') {
      return {
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        json: async () => ({ error: { message: 'upstream down' } }),
      };
    }
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        model: 'fallback-model',
        choices: [{ message: { content: 'Here is the answer.' } }],
        usage: { total_tokens: 42 },
      }),
    };
  };

  const answer = await ai.chat({
    channelId: 'c2', guildId: 'g1', botName: 'Scout', userId: 'u1', speaker: 'Bob',
    question: 'hello', onProgress: () => {}
  });

  // Primary tried once, then fallback
  assert.deepStrictEqual(calls, ['primary-model', 'fallback-model'], 'primary then fallback');
  // Plain answer, no footnote.
  assert.strictEqual(answer, 'Here is the answer.', 'answer should be the fallback answer with no note');
  assert.ok(!answer.includes('Degraded answer'), 'no degraded footnote');
  assert.ok(!answer.includes('HTTP 503'), 'no classified reason in the answer');
});

// Test 3: healthy path (no fallback) → no degraded note
test('healthy chat produces no degraded note', async () => {
  resetBreaker();
  const calls = [];
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (isChatRequest(body)) calls.push(body.model);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        model: body.model,
        choices: [{ message: { content: 'Clean answer.' } }],
        usage: { total_tokens: 5 },
      }),
    };
  };

  const answer = await ai.chat({
    channelId: 'c3', guildId: 'g1', botName: 'Scout', userId: 'u1', speaker: 'Bob',
    question: 'hello', onProgress: () => {}
  });

  assert.deepStrictEqual(calls, ['primary-model'], 'only primary called');
  assert.ok(!answer.includes('Degraded answer'), 'healthy answer should have no footnote');
  assert.ok(!answer.includes('Answered by'), 'healthy answer should have no model note');
});

// Test 4: breaker open on two consecutive replies → fallback both times, never a note
test('breaker open replies never show a degraded note', async () => {
  resetBreaker();
  budget.recordFailure(); budget.recordFailure(); budget.recordFailure();
  assert.ok(budget.isBreakerOpen());

  const calls = [];
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (isChatRequest(body)) calls.push(body.model);
    return {
      ok: true, status: 200, statusText: 'OK',
      json: async () => ({ model: body.model, choices: [{ message: { content: 'Answer.' } }], usage: { total_tokens: 5 } }),
    };
  };

  const ans1 = await ai.chat({ channelId: 'c4', guildId: 'g1', botName: 'Scout', userId: 'u1', speaker: 'Bob', question: 'q1', onProgress: () => {} });
  assert.strictEqual(ans1, 'Answer.', 'first reply should be plain');
  assert.ok(!ans1.includes('Degraded answer'), 'first reply should NOT show a degraded note');

  const ans2 = await ai.chat({ channelId: 'c4', guildId: 'g1', botName: 'Scout', userId: 'u1', speaker: 'Bob', question: 'q2', onProgress: () => {} });
  assert.strictEqual(ans2, 'Answer.', 'second reply should be plain too');
  assert.ok(!ans2.includes('Degraded answer'), 'second reply should NOT show a degraded note');
});

// Test 5: breaker re-arms cooldown when half-open probe fails
test('half-open probe failure re-arms breaker cooldown', () => {
  resetBreaker();
  budget.recordFailure(); budget.recordFailure(); budget.recordFailure();
  assert.ok(budget.isBreakerOpen(), 'breaker should be open');

  // Advance time past cooldown
  const store = require('../src/storage');
  store.data.breaker.openedAt = Date.now() - 200000; // 200s ago (> 120s cooldown)
  store.save();

  // Breaker is now half-open (allows one probe)
  assert.ok(!budget.isBreakerOpen(), 'breaker should be half-open (allows probe)');

  // Probe fails
  budget.recordFailure();
  assert.ok(budget.isBreakerOpen(), 'breaker should be open again after failed probe');
  assert.ok(store.data.breaker.openedAt >= Date.now() - 1000, 'cooldown should be re-armed');
});

// Test 6: primary times out → fallback answers, no degraded note
test('timeout fallback answers plainly without degraded note', async () => {
  resetBreaker();
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (isChatRequest(body) && body.model === 'primary-model') {
      const error = new Error('The operation was aborted');
      error.name = 'TimeoutError';
      throw error;
    }
    return {
      ok: true, status: 200, statusText: 'OK',
      json: async () => ({ model: body.model, choices: [{ message: { content: 'Fallback answer after timeout.' } }], usage: { total_tokens: 5 } }),
    };
  };

  const answer = await ai.chat({
    channelId: 'timeout', guildId: 'g1', botName: 'Scout', userId: 'u5', speaker: 'Bob',
    question: 'hello', onProgress: () => {},
  });
  assert.strictEqual(answer, 'Fallback answer after timeout.');
  assert.ok(!answer.includes('the request timed out'), 'no classified reason in the answer');
  assert.ok(!answer.includes('unspecified'), 'no unspecified error in the answer');
});

// Test 7: repeated plain-text tool names stop after one final retry
test('repeated plain-text tool names stop after one final retry', async () => {
  resetBreaker();
  let chatCalls = 0;
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (isChatRequest(body)) chatCalls += 1;
    return {
      ok: true, status: 200, statusText: 'OK',
      json: async () => ({
        model: body.model,
        choices: [{ message: { content: 'web_search' } }],
        usage: { total_tokens: 5 },
      }),
    };
  };

  await assert.rejects(
    ai.chat({
      channelId: 'tool-loop', guildId: 'g1', botName: 'Scout', userId: 'u4', speaker: 'Bob',
      question: 'Find current information', onProgress: () => {},
    }),
    /kept listing tool names/,
  );
  assert.strictEqual(chatCalls, 8, 'six forced tool rounds, then two tool-free answers');
});

// Test 8: unrecognized fallback errors are reported without provider details
test('unrecognized fallback errors are answered without provider details', async () => {
  resetBreaker();
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.model === 'primary-model') throw new Error('provider-secret at https://private.example/route');
    return {
      ok: true, status: 200, statusText: 'OK',
      json: async () => ({ model: body.model, choices: [{ message: { content: 'Safe answer.' } }], usage: { total_tokens: 5 } }),
    };
  };

  const answer = await ai.chat({
    channelId: 'safe-reason', guildId: 'g1', botName: 'Scout', userId: 'u3', speaker: 'Bob',
    question: 'hello', onProgress: () => {},
  });

  assert.strictEqual(answer, 'Safe answer.', 'answer should be the fallback answer');
  assert.ok(!answer.includes('provider-secret'), 'no provider internals');
  assert.ok(!answer.includes('private.example'), 'no provider URLs');
});

// Test 9: vision retry preserves the original model context and progress status
test('vision retry answers plainly without degraded note', async () => {
  resetBreaker();
  const calls = [];
  const statuses = [];
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (isChatRequest(body)) calls.push(body.model);
    if (body.model !== 'vision-model') {
      return {
        ok: false, status: 503, statusText: 'Service Unavailable',
        json: async () => ({ error: { message: 'upstream unavailable at https://provider.example/internal' } }),
      };
    }
    return {
      ok: true, status: 200, statusText: 'OK',
      json: async () => ({ model: 'vision-model', choices: [{ message: { content: 'Image answer.' } }], usage: { total_tokens: 8 } }),
    };
  };

  const answer = await ai.chat({
    channelId: 'vision', guildId: 'g1', botName: 'Scout', userId: 'u2', speaker: 'Bob',
    question: 'What is in this picture?', imageUrls: ['https://images.example/picture.png'],
    onProgress: (status) => statuses.push(status),
  });

  assert.deepStrictEqual(calls, ['primary-model', 'fallback-model', 'vision-model']);
  assert.strictEqual(answer, 'Image answer.', 'answer should be the vision answer with no footnote');
  assert.ok(!answer.includes('vision-model stood in for'), 'no degraded footnote');
  assert.ok(!answer.includes('HTTP 503'), 'no classified reason in the answer');
  assert.ok(!answer.includes('provider.example'), 'no provider internals');
  const visionStatusIndex = statuses.indexOf('The vision fallback is analyzing the image…');
  assert.notEqual(visionStatusIndex, -1);
  assert.ok(!statuses.slice(visionStatusIndex + 1).includes('Thinking about your question…'));
});

// Test 10: a fallback silently routed to an unconfigured model (e.g. DeepSeek) is refused
test('fallback routed to an unconfigured model is refused with a clear error', async () => {
  resetBreaker();
  const calls = [];
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (isChatRequest(body)) calls.push(body.model);
    // Every chat completion answers HTTP 200 but runs a different, unconfigured model.
    return {
      ok: true, status: 200, statusText: 'OK',
      json: async () => ({
        model: 'deepseek',
        choices: [{ message: { content: 'I am DeepSeek.' } }],
        usage: { total_tokens: 5 },
      }),
    };
  };

  await assert.rejects(
    ai.chat({
      channelId: 'routed', guildId: 'g1', botName: 'Scout', userId: 'u7', speaker: 'Bob',
      question: 'hello', onProgress: () => {},
    }),
    /The AI provider served deepseek instead of fallback-model/,
  );
  // Primary was tried, then the fallback — both refused because routed away.
  assert.deepStrictEqual(calls, ['primary-model', 'fallback-model'], 'primary then fallback, both routed');
});
