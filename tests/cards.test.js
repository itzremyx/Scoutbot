'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
const { fitText, graphemes, firstGrapheme, renderRankCard, renderLeaderboardCard } = require('../src/rankcard');
const { renderWelcomeCard, renderFarewellCard } = require('../src/welcomecard');

test('card text helpers preserve graphemes and fit measured widths', () => {
  assert.deepEqual(graphemes('A👨‍👩‍👧‍👦🇯🇵e\u0301'), ['A', '👨‍👩‍👧‍👦', '🇯🇵', 'e\u0301']);
  assert.equal(firstGrapheme('👨‍👩‍👧‍👦test'), '👨‍👩‍👧‍👦');

  const canvas = createCanvas(400, 100);
  const ctx = canvas.getContext('2d');
  ctx.font = '20px "Noto Sans JP", "Noto Emoji", monospace';
  const names = ['日本語 username', 'VeryLongLatinUsernameWithAnEmoji 👨‍👩‍👧‍👦', '🇯🇵e\u0301'.repeat(10)];
  for (const name of names) {
    const fitted = fitText(ctx, name, 120);
    assert.ok(ctx.measureText(fitted).width <= 120, `${JSON.stringify(fitted)} exceeds 120px`);
    assert.ok(!fitted.endsWith('\u200d'), 'must not cut off a ZWJ sequence');
  }
});

test('Noto Emoji is registered and renders emoji glyphs in canvas', (t) => {
  if (!GlobalFonts.families.some((f) => f.family === 'Noto Emoji')) {
    // The font ships in assets/fonts and is registered on module load; a checkout without it
    // must not fail the suite, only skip the rendering check.
    t.skip('Noto Emoji font not registered (assets/fonts/NotoEmoji-Regular.ttf missing)');
    return;
  }
  const canvas = createCanvas(100, 100);
  const ctx = canvas.getContext('2d');
  ctx.font = '64px "Noto Emoji"';
  const before = ctx.measureText('😀').width;
  ctx.fillText('😀', 4, 80);
  assert.ok(before > 0);
  const data = ctx.getImageData(0, 0, 100, 100).data;
  let ink = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 0) ink++;
  assert.ok(ink > 500, `emoji glyph rendered too few pixels: ${ink}`);
});

test('rank, leaderboard, welcome, and farewell cards render Japanese and emoji names', async () => {
  const username = 'テスト太郎 VeryLongMixedName 😀👨‍👩‍👧‍👦';
  const avatarUrl = null;
  const themeId = 'claude';
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const rank = await renderRankCard({ username, avatarUrl, themeId, level: 4, xp: 120, floor: 100, next: 150, rank: 2 });
  assert.ok(Buffer.isBuffer(rank) && rank.subarray(0, 8).equals(pngSignature));

  const leaderboard = await renderLeaderboardCard({ entries: [{ username, level: 4, xp: 120 }], themeId });
  assert.ok(Buffer.isBuffer(leaderboard) && leaderboard.subarray(0, 8).equals(pngSignature));

  const welcome = await renderWelcomeCard({ username, avatarUrl, themeId, memberCount: 10, joinDate: Date.now(), invitedBy: { tag: 'テスト 😀', count: 3 } });
  assert.ok(Buffer.isBuffer(welcome) && welcome.subarray(0, 8).equals(pngSignature));

  const farewell = await renderFarewellCard({ username, avatarUrl, themeId, memberCount: 9 });
  assert.ok(Buffer.isBuffer(farewell) && farewell.subarray(0, 8).equals(pngSignature));
});
