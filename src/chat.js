const { Events, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const ai = require('./ai');
const memory = require('./memory');
const config = require('./config');
const { splitText, makeEmbed, fail, answerPayload, feedbackPayload } = require('./utils');
const snipe = require('./snipe');
const link = require('./commands/link');
const store = require('./storage');

// Phrases that usually mean the admin wants a standing rule kept, not a one-off question.
const INSTRUCTION_HINT = /\b(remember|from now on|going forward|always|never|don'?t ever|make sure|rule|please (?:do )?(?:not )?(?:use|call|say|reply|answer|speak))\b/i;

// Admins (Manage Server) teaching the bot a rule for the whole server. Saved as a server instruction.
async function captureInstruction(message, question) {
  if (!message.guild || !INSTRUCTION_HINT.test(question)) return false;
  if (!message.member?.permissions?.has(PermissionFlagsBits.ManageGuild)) return false;

  const rule = await ai.extractInstruction(question);
  if (!rule) return false;

  const saved = memory.addInstruction(message.guild.id, rule);
  if (saved === 'full') {
    await message.reply(`I already have ${memory.MAX_INSTRUCTIONS} server rules. Remove one with /memory server-forget first.`).catch(() => {});
    return true;
  }
  if (saved) await message.reply(`Got it, I'll always remember this in this server: *${saved.text}*`).catch(() => {});
  return Boolean(saved);
}

// True when the message replies to a message the bot itself sent (no mention needed).
async function repliesToBot(message, client) {
  const refId = message.reference?.messageId;
  if (!refId || typeof message.channel?.messages?.fetch !== 'function') return false;
  const ref = await message.channel.messages.fetch(refId).catch(() => null);
  return ref?.author?.id === client.user.id;
}

// In a server the bot answers when mentioned, when in the dedicated AI channel,
// or when someone replies to one of its messages. In a DM every message is a question.
// Returns null when the message should be ignored, otherwise the question text.
async function questionOf(message, client) {
  const content = message.content ?? '';
  if (message.guild) {
    const channelId = message.channelId ?? message.channel?.id;
    const inAiChannel = channelId === config.aiChannelId;

    // Ticket channels: the AI answers the ticket opener's messages so the ticket never
    // feels empty. Staff messages are left alone so a human can take over.
    const ticket = store.data.guilds?.[message.guild.id]?.tickets?.[channelId];
    // Report tickets are handled by staff, and an explicit human request stops the AI too.
    if (ticket && !ticket.escalatedAt && !ticket.humanRequested && ticket.type !== 'report') {
      if (message.member?.permissions?.has(PermissionFlagsBits.ManageMessages)) return null;
      return content.trim();
    }

    // No fetch needed in the AI channel: everything there is already a question.
    const replying = !inAiChannel && (await repliesToBot(message, client).catch(() => false));
    if (!inAiChannel && !message.mentions.has(client.user) && !replying) return null;
    return content.replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '').trim();
  }
  return content.trim();
}

// Discord exposes attachment URLs directly; only pass image attachments to the vision model.
function imageUrlsOf(message) {
  return [...(message.attachments?.values?.() ?? [])]
    .filter((attachment) => attachment.contentType?.startsWith('image/') || /\.(?:png|jpe?g|gif|webp|bmp|avif)(?:\?|$)/i.test(attachment.url ?? ''))
    .map((attachment) => attachment.url)
    .filter(Boolean)
    .slice(0, 4);
}

// Message handler for chat replies: mentions, replies and AI channel in servers, plain conversation in DMs.
function register(client) {
  client.on(Events.MessageCreate, async (message) => {
    // Never react to the bot's own messages (prevents self-reply loops).
    if (message.author.bot) return;

    // Determine if this is a DM, get the question text and any image URLs.
    const isDM = !message.guild;
    const question = await questionOf(message, client);
    const imageUrls = imageUrlsOf(message);
    // Prefix command handling (e.g. "-snipe")
    // Message version missing? Replace with combined lines.
    const raw = message.content?.trim() ?? '';
    if (raw.startsWith('-')) {
      const [cmd, ...args] = raw.slice(1).trim().split(/\s+/);
      if (cmd.toLowerCase() === 'afk') {
        const afk = require('./afk');
        if (isDM) {
          await message.reply('AFK only works in a server: `/afk <message>` or `-afk <message>` there.').catch(() => {});
          return;
        }
        const text = args.join(' ').trim();
        if (/^(off|end)$/i.test(text)) {
          if (!afk.clearAfk(message.guild.id, message.author.id)) {
            await message.reply('You are not marked as AFK.').catch(() => {});
            return;
          }
          await message.reply('AFK cleared, you are back online.').catch(() => {});
          return;
        }
        if (!text) {
          const current = afk.getAfk(message.guild.id, message.author.id);
          if (current) await message.reply(`Your AFK status: *${current.message}*`).catch(() => {});
          else await message.reply('Usage: `-afk <message>` to set your status, `-afk off` to clear it.').catch(() => {});
          return;
        }
        afk.setAfk(message.guild.id, message.author.id, text);
        await message.reply(`You are now AFK: *${text}* (clear with \`-afk off\` or by sending any message).`).catch(() => {});
        return;
      }
      if (cmd.toLowerCase() === 'snipe') {
        const sub = args[0] ? args[0].toLowerCase() : null;
        if (sub === 'clear') {
          if (!message.member?.permissions?.has(PermissionFlagsBits.ManageMessages)) {
            await message.reply('You need Manage Messages permission to clear the snipe.').catch(() => {});
            return;
          }
          if (!snipe.clear(message.channel.id)) {
            await message.reply('There is no sniped message in this channel yet.').catch(() => {});
            return;
          }
          await message.reply('The sniped message for this channel has been forgotten.').catch(() => {});
          return;
        }
        const captured = snipe.peek(message.channel.id);
        if (!captured) {
          await message.reply('No message has been deleted in this channel since I started watching.').catch(() => {});
          return;
        }
        const author = captured.author;
        const age = Math.max(0, Math.round((Date.now() - captured.at) / 1000));
        const body = [captured.content,
          ...captured.attachments.map((file) => `[attachment: ${file.name}](${file.url})`),
          ...captured.embeds.filter((embed) => embed.url).map((embed) => `[embed](${embed.url})`)
        ].filter(Boolean).join('\n');
        const embed = makeEmbed('info', 'Deleted message', body || '*The message had no text or attachments.*')
          .setAuthor({ name: `${author.username ?? 'Unknown'}${author.tag ? ` (${author.tag})` : ''}`, iconURL: null })
          .addFields({ name: 'Deleted', value: `${age}s ago`, inline: true }, { name: 'Channel', value: `${message.channel}`, inline: true });
        if (captured.url) embed.setFooter({ text: captured.url });
        await message.channel.send({ embeds: [embed] }).catch(() => {});
        return;
      }
      if (cmd.toLowerCase() === 'link') {
        const code = args[0]?.trim();
        if (!code) {
          await message.reply('Usage: `-link <code>` (6-character code from your ScoutCode account).').catch(() => {});
          return;
        }
        const status = await message.reply('Linking your account…').catch(() => null);
        const result = await link.linkAccount(code, message.author.id, message.author.tag || message.author.username);
        if (!result.ok) {
          const embed = makeEmbed('error', 'Account Linking Failed', result.error);
          if (status) await status.edit({ embeds: [embed] }).catch(() => {});
          else await message.reply({ embeds: [embed] }).catch(() => {});
          return;
        }
        const rewardFormatted = `$${Number(result.reward || 0.25).toFixed(2)}`;
        const embed = makeEmbed(
          'success',
          'Account Linked!',
          `Your Discord account has been successfully linked to ScoutCode account **${result.username}**.

**${rewardFormatted}** has been added to your permanent balance!`
        );
        if (status) await status.edit({ content: null, embeds: [embed] }).catch(() => {});
        else await message.reply({ embeds: [embed] }).catch(() => {});
        return;
      }
    }

    // Text-style shortcut: "/link <code>" typed as a normal message instead of the slash command.
    if (/^\/link(?:\s|$)/i.test(raw)) {
      const code = raw.replace(/^\/link/i, '').trim();
      if (!code) {
        await message.reply('Usage: `/link <code>` (6-character code from your ScoutCode account).').catch(() => {});
        return;
      }
      const status = await message.reply('Linking your account…').catch(() => null);
      const result = await link.linkAccount(code, message.author.id, message.author.tag || message.author.username);
      if (!result.ok) {
        const embed = makeEmbed('error', 'Account Linking Failed', result.error);
        if (status) await status.edit({ embeds: [embed] }).catch(() => {});
        else await message.reply({ embeds: [embed] }).catch(() => {});
        return;
      }
      const rewardFormatted = `$${Number(result.reward || 0.25).toFixed(2)}`;
      const embed = makeEmbed(
        'success',
        'Account Linked!',
        `Your Discord account has been successfully linked to ScoutCode account **${result.username}**.\n\n**${rewardFormatted}** has been added to your permanent balance!`
      );
      if (status) await status.edit({ content: null, embeds: [embed] }).catch(() => {});
      else await message.reply({ embeds: [embed] }).catch(() => {});
      return;
    }

    // Banned members cannot run slash commands in the server, so a DM starting with
    // "appeal <reason>" is accepted as an appeal shortcut.
    if (isDM && /^appeal\b/i.test(raw)) {
      const appeals = require('./appeals');
      const reason = raw.replace(/^appeal\b/i, '').trim();
      if (!reason) {
        await message.reply('To appeal, send: `appeal <your reason>` (at least 10 characters).').catch(() => {});
        return;
      }
      const result = await appeals
        .submitAppeal(client, message.author, reason, { source: 'dm' })
        .catch(() => ({ error: 'Something went wrong while submitting your appeal. Try again later.' }));
      await message.reply(result.error ?? result.message).catch(() => {});
      return;
    }

    // question is null when the message was not meant for the bot (no mention, no reply to it,
    // not the AI channel) — stay silent instead of pinging back in every channel. This also
    // means images are only analyzed when the message is addressed to the bot, never on their own.
    if (question === null) return;

    if (!question && !imageUrls.length) {
      const hint = 'Yes? Ask me something or attach an image.';
      await (isDM ? message.channel.send(hint) : message.reply(hint)).catch(() => {});
      return;
    }

    const prompt = question || 'Please analyze the attached image(s) and describe what you see.';

    if (await captureInstruction(message, question).catch(() => false)) return;

    // One status message shows each step, then becomes the answer. Edits run in order so a late
    // progress edit can never overwrite the final answer. The status message is only sent after a
    // short delay, so an answer that comes back immediately is posted as a plain reply instead of
    // leaving a stray "Starting…" message behind; the latest step text is used when it is sent.
    let shown = null;
    let finished = false;
    let lastStatus = null;
    let queue = Promise.resolve();
    const progress = (text) => {
      lastStatus = text;
      queue = queue.then(() => shown?.edit(text)).catch(() => {});
    };
    const shownReady = new Promise((resolve) => {
      setTimeout(() => {
        if (finished) return resolve();
        message.reply(lastStatus ?? '⏳ Starting…')
          .then((shownMsg) => { shown = shownMsg; resolve(); })
          .catch(() => resolve());
      }, 400);
    });
    const channelId = message.channelId ?? message.channel.id;
    await message.channel.sendTyping().catch(() => {});
    // The typing indicator only lasts a few seconds; refresh it while the AI thinks.
    const typing = setInterval(() => message.channel.sendTyping().catch(() => {}), 8000);
    try {
      const answer = await ai.chat({
        channelId,
        guildId: message.guild?.id,
        botName: client.user.username,
        userId: message.author.id,
        speaker: message.author.username,
        question: prompt,
        imageUrls,
        onProgress: progress,
      });
      await shownReady;
      await queue;
      finished = true;
      const disclaimer = isDM ? '\n\n-# By using ScoutBot, you agree that your data might be re-used to train our model.' : '';
      const [first, ...rest] = splitText(answer + disclaimer);
      if (shown) await shown.edit(feedbackPayload(first)).catch(() => message.reply(feedbackPayload(first)));
      else await message.reply(feedbackPayload(first));
      for (const part of rest) await message.channel.send(answerPayload(part));
      // Keep long AI conversations out of the main channel: answer in a linked thread on public servers.
      // Ticket channels are already dedicated: never spawn a thread inside them.
      const settings = message.guild ? store.data.guilds?.[message.guild.id] : null;
      const inTicket = settings?.tickets?.[channelId];
      if (!isDM && channelId !== config.aiChannelId && !inTicket && message.channel?.isThreadable?.()) {
        const created = await message.channel.threads.create({
          name: `AI — ${(question || 'question').slice(0, 80)}`,
          autoArchiveDuration: 60,
          reason: 'AI answer thread',
        }).catch(() => null);
        if (created) {
          const [tFirst, ...tRest] = splitText(answer);
          await created.send(answerPayload(tFirst));
          for (const part of tRest) await created.send(answerPayload(part));
        }
      }
    } catch (err) {
      clearInterval(typing);
      await shownReady;
      await queue;
      finished = true;
      const text = `⚠️ ${err.message || err.name || 'Something went wrong.'}`.trim();
      await (shown ? shown.edit(text) : message.reply(text)).catch(() => {});
    } finally {
      clearInterval(typing);
    }
  });
}

module.exports = { register, questionOf, imageUrlsOf };
