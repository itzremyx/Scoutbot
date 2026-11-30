const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { drawEditorFrame, THEMES, fitText, firstGrapheme } = require('./rankcard');

// Japanese glyphs: Noto Sans JP is registered in rankcard.js (required above); add it to the stacks.
const W = 900;
const H = 340;
const FONT_STACK = '"Noto Sans JP", "Noto Emoji", Consolas, "Cascadia Mono", "Courier New", monospace';
const FONT = `22px ${FONT_STACK}`;
const TEXT_FONT = `20px ${FONT_STACK}`;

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

// Same chrome and themes as the rank card, so the welcome reads as a level-up in the same family.
function drawTokens(ctx, x, y, tokens) {
  ctx.font = FONT;
  ctx.textAlign = 'left';
  for (const [text, color] of tokens) {
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
    x += ctx.measureText(text).width;
  }
}

// Short English greetings and goodbyes, shown as a code comment so they stay in the editor theme.
const HELLOS = [
  'Glad you made it.',
  'Welcome aboard.',
  'Good to see you here.',
  'Pull up a chair.',
  'The more, the merrier.',
  'Hello there.',
  'Nice of you to drop in.',
  'Make yourself at home.',
];

const GOODBYES = [
  'See you around.',
  'Take care.',
  'Until next time.',
  'Safe travels.',
  'The door stays open.',
  'Catch you later.',
  'Thanks for stopping by.',
  'Farewell for now.',
];

const pick = (list) => list[Math.floor(Math.random() * list.length)];

function formatDate(ms) {
  if (!ms) return 'unknown';
  return new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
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

// Welcome card for a member who joined: member, member count, join date. Same frame as rank.ts.
async function renderWelcomeCard({ username, avatarUrl, themeId, memberCount, joinDate, invitedBy = null }) {
  const theme = THEMES[themeId] ?? THEMES.claude;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  drawEditorFrame(ctx, W, H, 'welcome.ts', theme);

  // Keep the code line inside the card width; the avatar column starts around x≈690.
  const CODE_MAX_W = 690 - 92;
  ctx.font = FONT;
  const codePrefixWidth = ctx.measureText('const member = ').width + ctx.measureText('"";').width;
  const codeName = fitText(ctx, username, CODE_MAX_W - codePrefixWidth, '…', (name) => JSON.stringify(name));
  const inviterPrefix = invitedBy ? `${invitedBy.tag} (${invitedBy.count})` : '';
  // The inviter line uses its own, longer prefix ("const invitedBy = "), so measure that one.
  const inviterPrefixWidth = ctx.measureText('const invitedBy = ').width + ctx.measureText('"";').width;
  const inviterName = invitedBy ? fitText(ctx, inviterPrefix, CODE_MAX_W - inviterPrefixWidth, '…', (name) => JSON.stringify(name)) : null;

  const inviterValue = invitedBy
    ? [JSON.stringify(inviterName), SYNTAX.string]
    : ['null', SYNTAX.keyword];
  const lines = [
    [['// Scoutcode Welcome', SYNTAX.comment]],
    [['const', SYNTAX.keyword], [' member', SYNTAX.name], [' = ', SYNTAX.punct], [JSON.stringify(codeName), SYNTAX.string], [';', SYNTAX.punct]],
    [['const', SYNTAX.keyword], [' memberCount', SYNTAX.name], [' = ', SYNTAX.punct], [String(memberCount ?? 0), SYNTAX.number], [';', SYNTAX.punct]],
    [['const', SYNTAX.keyword], [' joined', SYNTAX.name], [' = ', SYNTAX.punct], [JSON.stringify(formatDate(joinDate)), SYNTAX.string], [';', SYNTAX.punct]],
    [['const', SYNTAX.keyword], [' invitedBy', SYNTAX.name], [' = ', SYNTAX.punct], inviterValue, [';', SYNTAX.punct]],
    [['// "', SYNTAX.comment], [pick(HELLOS), SYNTAX.comment], ['"', SYNTAX.comment]],
  ];
  lines.forEach((tokens, i) => {
    const y = 104 + i * 30;
    ctx.font = FONT;
    ctx.textAlign = 'right';
    ctx.fillStyle = SYNTAX.gutter;
    ctx.fillText(String(i + 1), 64, y);
    drawTokens(ctx, 92, y, tokens);
  });

  // Avatar on the right, like the rank card.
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
  ctx.fillText(`Member #${memberCount ?? 0}`, cx, 248);

  return canvas.encode('png');
}

// Farewell card for a member who left. Same frame as the welcome card, but no inviter line:
// memberCount is the count after the member has left.
async function renderFarewellCard({ username, avatarUrl, themeId, memberCount }) {
  const theme = THEMES[themeId] ?? THEMES.claude;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  drawEditorFrame(ctx, W, H, 'farewell.ts', theme);

  const CODE_MAX_W = 690 - 92;
  ctx.font = FONT;
  const codePrefixWidth = ctx.measureText('const member = ').width + ctx.measureText('"";').width;
  const codeName = fitText(ctx, username, CODE_MAX_W - codePrefixWidth, '…', (name) => JSON.stringify(name));

  const lines = [
    [['// Scoutcode Farewell', SYNTAX.comment]],
    [['const', SYNTAX.keyword], [' member', SYNTAX.name], [' = ', SYNTAX.punct], [JSON.stringify(codeName), SYNTAX.string], [';', SYNTAX.punct]],
    [['const', SYNTAX.keyword], [' memberCount', SYNTAX.name], [' = ', SYNTAX.punct], [String(memberCount ?? 0), SYNTAX.number], [';', SYNTAX.punct]],
    [['const', SYNTAX.keyword], [' status', SYNTAX.name], [' = ', SYNTAX.punct], ['"left"', SYNTAX.string], [';', SYNTAX.punct]],
    [['// "', SYNTAX.comment], [pick(GOODBYES), SYNTAX.comment], ['"', SYNTAX.comment]],
  ];
  lines.forEach((tokens, i) => {
    const y = 104 + i * 30;
    ctx.font = FONT;
    ctx.textAlign = 'right';
    ctx.fillStyle = SYNTAX.gutter;
    ctx.fillText(String(i + 1), 64, y);
    drawTokens(ctx, 92, y, tokens);
  });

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
  ctx.fillText(`${memberCount ?? 0} members left`, cx, 248);

  return canvas.encode('png');
}

module.exports = { renderWelcomeCard, renderFarewellCard };
