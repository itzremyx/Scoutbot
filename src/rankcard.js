const path = require('path');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');

// Extra glyph coverage for usernames: Noto Sans JP for kana/kanji and Noto Emoji for emoji, so
// neither renders as tofu boxes. Both are optional: a missing font only costs that coverage.
// Skia resolves glyph-by-glyph through the stack, so the fallbacks below are enough.
try {
  const jpFont = path.join(__dirname, '..', 'node_modules', '@embedpdf', 'fonts-jp', 'fonts', 'NotoSansJP-Regular.otf');
  GlobalFonts.registerFromPath(jpFont, 'Noto Sans JP');
} catch (err) {
  console.error('[rankcard] failed to register JP font:', err.message);
}
try {
  const emojiFont = path.join(__dirname, '..', 'assets', 'fonts', 'NotoEmoji-Regular.ttf');
  GlobalFonts.registerFromPath(emojiFont, 'Noto Emoji');
} catch (err) {
  console.error('[rankcard] failed to register emoji font:', err.message);
}

const FONT_STACK = '"Noto Sans JP", "Noto Emoji", Consolas, "Cascadia Mono", "Courier New", monospace';

const W = 900;
const H = 340;
const FONT = `22px ${FONT_STACK}`;
const TEXT_FONT = `20px ${FONT_STACK}`;
const SMALL_FONT = `16px ${FONT_STACK}`;

const SYNTAX = {
  keyword: '#569cd6',
  name: '#9cdcfe',
  punct: '#d4d4d4',
  string: '#ce9178',
  number: '#b5cea8',
  comment: '#6a9955',
  gutter: '#858585',
  text: '#d4d4d4',
};

// Simple vector marks inspired by each model family. They are drawn here, not copies of official logos.
function drawClaude(ctx, x, y, r, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = r * 0.22;
  ctx.lineCap = 'round';
  for (let i = 0; i < 8; i += 1) {
    const a = (i * Math.PI) / 4;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * r * 0.25, y + Math.sin(a) * r * 0.25);
    ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    ctx.stroke();
  }
}

function drawGpt(ctx, x, y, r, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = r * 0.16;
  ctx.beginPath();
  for (let i = 0; i < 6; i += 1) {
    const a = (i * Math.PI) / 3;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, r * 0.35, 0, Math.PI * 2);
  ctx.stroke();
}

function drawGemini(ctx, x, y, r, color) {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.quadraticCurveTo(x, y, x, y + r);
  ctx.quadraticCurveTo(x, y, x - r, y);
  ctx.quadraticCurveTo(x, y, x, y - r);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function drawGrok(ctx, x, y, r, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = r * 0.28;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x - r * 0.8, y - r * 0.8);
  ctx.lineTo(x + r * 0.8, y + r * 0.8);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + r * 0.8, y - r * 0.8);
  ctx.lineTo(x - r * 0.5, y + r * 0.9);
  ctx.stroke();
}

function drawMuse(ctx, x, y, r, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = r * 0.2;
  for (const k of [1, 0.66, 0.33]) {
    ctx.beginPath();
    ctx.arc(x, y, r * k, 0, Math.PI * 1.5);
    ctx.stroke();
  }
}

const THEMES = {
  claude: { label: 'Claude', accent: '#d97757', glyph: drawClaude },
  gpt: { label: 'GPT', accent: '#10a37f', glyph: drawGpt },
  gemini: { label: 'Gemini', accent: '#4f8cff', glyph: drawGemini },
  grok: { label: 'Grok', accent: '#e6e6e6', glyph: drawGrok },
  muse: { label: 'Muse', accent: '#ff6ad5', glyph: drawMuse },
};

const THEME_CHOICES = Object.entries(THEMES).map(([value, theme]) => ({ name: theme.label, value }));

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Draws [text, color] pieces one after another on the same line.
function drawTokens(ctx, x, y, tokens) {
  ctx.font = FONT;
  ctx.textAlign = 'left';
  for (const [text, color] of tokens) {
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
    x += ctx.measureText(text).width;
  }
}

// Grapheme-aware helpers: a name can contain emoji sequences, flags or combining accents, so we
// never slice by UTF-16 units (that splits surrogate pairs and leaves a broken half-glyph).
// Intl.Segmenter is available in every Node 18+ build (package.json engines requires it); the
// Array.from fallback only runs on an older runtime, where code points stay whole but ZWJ
// sequences and flags can be cut, so text degrades instead of throwing.
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const graphemes = (text) => (segmenter ? Array.from(segmenter.segment(String(text)), (s) => s.segment) : Array.from(String(text)));
const firstGrapheme = (text) => graphemes(text)[0] ?? '?';

const shorten = (text, max) => {
  const parts = graphemes(String(text));
  return parts.length > max ? `${parts.slice(0, max - 1).join('')}…` : String(text);
};

// Truncates `text` to `maxWidth` pixels using the context's current font. Measuring replaces the
// old character-count limit, which clipped CJK names early and let wide glyphs overflow the card.
// `format` only shapes what is measured (pass JSON.stringify when the caller renders the result
// inside quotes, because escaping can change the width); the raw string is returned and the caller
// applies the same formatting when drawing.
function fitText(ctx, text, maxWidth, ellipsis = '…', format = (value) => value) {
  const value = String(text ?? '');
  if (maxWidth <= 0) return '';
  if (ctx.measureText(format(value)).width <= maxWidth) return value;
  let out = '';
  for (const part of graphemes(value)) {
    const candidate = out + part + ellipsis;
    if (ctx.measureText(format(candidate)).width > maxWidth) break;
    out += part;
  }
  if (out) return out.trimEnd() + ellipsis;
  return ctx.measureText(format(ellipsis)).width <= maxWidth ? ellipsis : '';
}

// The shared code-editor chrome (window, tab, traffic lights, model glyph). Reused by the
// welcome card so both cards stay visually in the same family.
function drawEditorFrame(ctx, W, H, tabLabel, theme) {
  roundRect(ctx, 0, 0, W, H, 22);
  ctx.fillStyle = '#1e1e1e';
  ctx.fill();
  ctx.save();
  roundRect(ctx, 0, 0, W, H, 22);
  ctx.clip();
  ctx.fillStyle = '#252526';
  ctx.fillRect(0, 0, W, 44);
  ctx.restore();
  for (const [color, x] of [['#ff5f57', 24], ['#febc2e', 44], ['#28c840', 64]]) {
    ctx.beginPath();
    ctx.arc(x, 22, 6, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }
  ctx.fillStyle = '#1e1e1e';
  ctx.fillRect(84, 0, 170, 44);
  ctx.fillStyle = theme.accent;
  ctx.fillRect(84, 0, 170, 2);
  ctx.font = SMALL_FONT;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#cccccc';
  ctx.fillText(tabLabel, 104, 28);
  ctx.textAlign = 'right';
  ctx.fillStyle = theme.accent;
  ctx.fillText(theme.label, W - 44, 28);
  theme.glyph(ctx, W - 24, 22, 9, theme.accent);
}

// "2h 14m", "45m" or "3h" — voice time as hours and minutes.
function formatDuration(ms) {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours && rest) return `${hours}h ${rest}m`;
  if (hours) return `${hours}h`;
  return `${rest}m`;
}

async function loadAvatar(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    return await loadImage(Buffer.from(await res.arrayBuffer()));
  } catch {
    return null;
  }
}

// Renders a code-editor style card and returns PNG bytes. The avatar is only kept in memory.
async function renderRankCard({ username, avatarUrl, themeId, level, xp, floor, next, rank, messages = 0, voiceMs = 0 }) {
  const theme = THEMES[themeId] ?? THEMES.claude;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  drawEditorFrame(ctx, W, H, 'rank.ts', theme);

  // Text runs stop before the avatar column (x≈690) so a long name never runs under the picture.
  const CODE_MAX_W = 690 - 92;
  ctx.font = FONT;
  const codePrefixWidth = ctx.measureText('const user = ').width + ctx.measureText('"";').width;
  const codeName = fitText(ctx, username, CODE_MAX_W - codePrefixWidth, '…', (name) => JSON.stringify(name));

  // Code body: a line-numbered gutter with the member's stats written as constants.
  const lines = [
    [['// Scoutcode Rank Card', SYNTAX.comment]],
    [['const', SYNTAX.keyword], [' user', SYNTAX.name], [' = ', SYNTAX.punct], [JSON.stringify(codeName), SYNTAX.string], [';', SYNTAX.punct]],
    [['const', SYNTAX.keyword], [' level', SYNTAX.name], [' = ', SYNTAX.punct], [String(level), SYNTAX.number], [';', SYNTAX.punct]],
    [['const', SYNTAX.keyword], [' xp', SYNTAX.name], [' = ', SYNTAX.punct], [String(xp), SYNTAX.number], [';', SYNTAX.punct]],
    [['const', SYNTAX.keyword], [' nextLevel', SYNTAX.name], [' = ', SYNTAX.punct], [String(next), SYNTAX.number], [';', SYNTAX.punct]],
    [['const', SYNTAX.keyword], [' rank', SYNTAX.name], [' = ', SYNTAX.punct], [JSON.stringify(`#${rank}`), SYNTAX.string], [';', SYNTAX.punct]],
    [['const', SYNTAX.keyword], [' messages', SYNTAX.name], [' = ', SYNTAX.punct], [String(messages), SYNTAX.number], [';', SYNTAX.punct]],
    [['const', SYNTAX.keyword], [' voiceTime', SYNTAX.name], [' = ', SYNTAX.punct], [JSON.stringify(formatDuration(voiceMs)), SYNTAX.string], [';', SYNTAX.punct]],
  ];
  lines.forEach((tokens, i) => {
    const y = 96 + i * 30;
    ctx.font = FONT;
    ctx.textAlign = 'right';
    ctx.fillStyle = SYNTAX.gutter;
    ctx.fillText(String(i + 1), 64, y);
    drawTokens(ctx, 92, y, tokens);
  });

  // Progress bar toward the next level.
  const span = Math.max(1, next - floor);
  const fraction = Math.min(1, Math.max(0, (xp - floor) / span));
  const barX = 92;
  const barY = 310;
  const barW = 470;
  const barH = 14;
  roundRect(ctx, barX, barY, barW, barH, 7);
  ctx.fillStyle = '#3c3c3c';
  ctx.fill();
  roundRect(ctx, barX, barY, Math.max(barH, barW * fraction), barH, 7);
  ctx.fillStyle = theme.accent;
  ctx.fill();
  ctx.font = SMALL_FONT;
  ctx.textAlign = 'left';
  ctx.fillStyle = SYNTAX.gutter;
  ctx.fillText(`${Math.floor(fraction * 100)}%`, barX + barW + 16, barY + 12);

  // Avatar on the right, with the username, level and server rank below it.
  const cx = 748;
  const cy = 124;
  const r = 56;
  const avatar = await loadAvatar(avatarUrl);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  if (avatar) {
    ctx.drawImage(avatar, cx - r, cy - r, r * 2, r * 2);
  } else {
    ctx.fillStyle = theme.accent;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    ctx.font = `48px ${FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#1e1e1e';
    ctx.fillText(firstGrapheme(username).toUpperCase(), cx, cy + 16);
  }
  ctx.restore();
  ctx.beginPath();
  ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
  ctx.strokeStyle = theme.accent;
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.font = TEXT_FONT;
  ctx.textAlign = 'center';
  ctx.fillStyle = SYNTAX.text;
  ctx.fillText(fitText(ctx, username, r * 2 + 40), cx, 218);
  ctx.fillStyle = theme.accent;
  ctx.fillText(`Level ${level} | #${rank}`, cx, 248);

  return canvas.encode('png');
}

// Renders a leaderboard card showing the top members by XP. Taller than the rank card so it can
// hold a full top-10 without cramping; same editor chrome and theme.
const LB_W = 900;
const LB_H = 560;

async function renderLeaderboardCard({ entries, themeId }) {
  const theme = THEMES[themeId] ?? THEMES.claude;
  const canvas = createCanvas(LB_W, LB_H);
  const ctx = canvas.getContext('2d');
  drawEditorFrame(ctx, LB_W, LB_H, 'leaderboard.ts', theme);

  const top = entries.slice(0, 10);
  const lines = [
    [['// Scoutcode Leaderboard', SYNTAX.comment]],
    [['const', SYNTAX.keyword], [' topTen', SYNTAX.name], [' = ', SYNTAX.punct], ['[', SYNTAX.punct]],
  ];
  // Each row is measured with the real font: the name shrinks until the whole JSON string fits,
  // so wide (CJK) names no longer push the XP total past the right edge.
  ctx.font = FONT;
  const rowMaxW = LB_W - 44 - 92;
  top.forEach((entry, i) => {
    const last = i === top.length - 1;
    const tail = `${last ? ';' : ','}`;
    const prefix = `${i + 1}. `;
    const suffix = ` — Lv ${entry.level} · ${entry.xp} XP`;
    // fitText measures every candidate with the ellipsis already appended, so the budget only
    // has to cover the prefix and the suffix.
    const nameBudget = rowMaxW - ctx.measureText(prefix + '"').width - ctx.measureText(suffix + `"${tail}`).width;
    const name = fitText(ctx, entry.username, nameBudget, '…', (value) => JSON.stringify(value).slice(1, -1));
    const row = `${i + 1}. ${name} — Lv ${entry.level} · ${entry.xp} XP`;
    lines.push([
      [JSON.stringify(row), SYNTAX.string],
      [tail, SYNTAX.punct],
    ]);
  });
  lines.push([
    ['];', SYNTAX.punct],
    ['// server XP totals', SYNTAX.comment],
  ]);

  // Fit the array rows by using a smaller line height for the list itself.
  lines.forEach((tokens, i) => {
    const y = 96 + i * 34;
    ctx.font = FONT;
    ctx.textAlign = 'right';
    ctx.fillStyle = SYNTAX.gutter;
    ctx.fillText(String(i + 1), 64, y);
    drawTokens(ctx, 92, y, tokens);
  });

  return canvas.encode('png');
}

module.exports = { renderRankCard, renderLeaderboardCard, THEME_CHOICES, formatDuration, drawEditorFrame, THEMES, fitText, shorten, graphemes, firstGrapheme };
