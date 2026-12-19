const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Events,
  MessageFlags,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
} = require('discord.js');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const store = require('./storage');
const health = require('./health');
const activity = require('./activity');
const ai = require('./ai');
const webhook = require('./webhook');
const { fail, makeEmbed, sendLog } = require('./utils');

const TICKET_TYPES = {
  help: { label: 'Help', emoji: '❓', description: 'Ask for help or a question' },
  partnership: { label: 'Partnership', emoji: '🤝', description: 'Propose a partnership' },
  report: { label: 'Bug report', emoji: '🐛', description: 'Report a bug or a problem' },
};

// Ticket priority levels. Displayed in the embed and used for escalation.
const PRIORITIES = {
  low: { label: 'Low', emoji: '🟢', color: 0x3ddc91 },
  normal: { label: 'Normal', emoji: '🔵', color: 0x7c8cff },
  high: { label: 'High', emoji: '🟠', color: 0xf5a623 },
  urgent: { label: 'Urgent', emoji: '🔴', color: 0xef4444 },
};

// How long the assistant has before it must judge the ticket (priority, then resolution).
const PRIORITY_AFTER_MS = 2 * 60 * 1000; // 2 minutes: enough to read the request
const ESCALATE_AFTER_MS = 10 * 60 * 1000; // 10 minutes: then a human is pulled in

// Categories the assistant cannot settle on its own: those tickets are handed to staff
// instead of being "answered" by the AI.
const AI_CANNOT_RESOLVE = new Set(['partnership']);

// Reads the AI verdict. The model is asked for two short lines but the parsing stays tolerant:
// anything unclear falls back to "needs a human", so a ticket is never silently dropped.
function parseVerdict(text, fallbackPriority = 'normal') {
  const raw = String(text || '').toUpperCase();
  const priorityMatch = raw.match(/PRIORITY\s*[:\-]?\s*(LOW|NORMAL|HIGH|URGENT)/);
  const priority = priorityMatch ? priorityMatch[1].toLowerCase() : fallbackPriority;
  const resolved = /^\s*RESOLVED\b/.test(raw) || /\bRESOLVED\b/.test(raw.split('\n')[0] || '');
  return { resolved, priority: PRIORITIES[priority] ? priority : fallbackPriority };
}

const CATEGORY_NAME = 'Tickets';
const STAFF_PERMISSIONS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.ModerateMembers,
];
const TICKET_USER_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.AttachFiles,
  PermissionFlagsBits.EmbedLinks,
];

function buildPanel(guild) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId('ticket:select')
    .setPlaceholder('Choose a ticket type')
    .addOptions(
      Object.entries(TICKET_TYPES).map(([value, type]) => ({
        label: type.label,
        description: type.description,
        value,
        emoji: { name: type.emoji },
      })),
    );

  return {
    embeds: [
      makeEmbed(
        'info',
        `🎫 ${guild.name} Support`,
        'Need help, want to report a bug or talk about a partnership? Pick a category below and a private ticket will be opened for you. For a detailed bug report with a tracking issue, use **/report**.',
      ),
    ],
    components: [new ActionRowBuilder().addComponents(menu)],
  };
}

// Ticket "Tickets" category is created on first use and remembered.
async function getTicketCategory(guild) {
  const settings = store.guild(guild.id);
  if (settings.ticketCategoryId) {
    const existing = await guild.channels.fetch(settings.ticketCategoryId).catch(() => null);
    if (existing) return existing;
  }

  const category = await guild.channels.create({ name: CATEGORY_NAME, type: ChannelType.GuildCategory });
  settings.ticketCategoryId = category.id;
  store.save();
  return category;
}

const MAX_TICKETS_PER_CATEGORY = 3;

// A ticket with no message for this long is closed automatically (with a transcript).
// Configurable via config.json (`ticketInactiveHours`) or the dashboard; the dashboard value
// is stored on the guild record so it applies immediately. Defaults to 92 hours.
const INACTIVE_CLOSE_HOURS_DEFAULT = 92;
function inactiveCloseHours(guildId) {
  const saved = Number(store.guild(guildId).ticketInactiveHours);
  if (Number.isFinite(saved) && saved > 0) return saved;
  const fromConfig = Number(config.ticketInactiveHours);
  if (Number.isFinite(fromConfig) && fromConfig > 0) return fromConfig;
  return INACTIVE_CLOSE_HOURS_DEFAULT;
}
const inactiveCloseMs = (guildId) => inactiveCloseHours(guildId) * 60 * 60 * 1000;
// A warning is posted in the ticket channel this many hours before the automatic close,
// once per idle period (a new human message resets it). 0 disables the warning.
const INACTIVE_NOTICE_HOURS_DEFAULT = 12;
function inactiveNoticeHours(guildId) {
  const saved = store.guild(guildId).ticketInactiveNoticeHours;
  if (saved !== undefined && saved !== null && Number.isFinite(Number(saved)) && Number(saved) >= 0) return Number(saved);
  const fromConfig = config.ticketInactiveNoticeHours;
  if (fromConfig !== undefined && fromConfig !== null && Number.isFinite(Number(fromConfig)) && Number(fromConfig) >= 0) return Number(fromConfig);
  return INACTIVE_NOTICE_HOURS_DEFAULT;
}
const TICKET_CHECK_EVERY_MS = 10 * 60 * 1000;
// Priority and escalation checks need a shorter beat than the inactivity sweep.
const TICKET_EVAL_EVERY_MS = 60 * 1000;
// Guards against two close paths (button + scheduler) racing on the same channel.
const closing = new Set();

const lastActivityOf = (ticket) => ticket.lastActivity ?? ticket.createdAt ?? 0;

// One rating button per star. The custom id carries everything the DM handler needs, because the
// ticket channel is already deleted when the member answers.
function feedbackRow(ticket, guildId) {
  return new ActionRowBuilder().addComponents(
    [1, 2, 3, 4, 5].map((rating) =>
      new ButtonBuilder()
        .setCustomId(`ticket:feedback:${guildId}:${ticket.type}:${ticket.userId}:${rating}`)
        .setLabel(`${rating} ★`)
        .setStyle(ButtonStyle.Secondary),
    ),
  );
}

// Records activity in a ticket channel. Writes at most once a minute per ticket so a busy
// conversation does not rewrite the store on every message.
function touchTicket(guildId, channelId) {
  const ticket = store.data.guilds[guildId]?.tickets?.[channelId];
  if (!ticket) return;
  const now = Date.now();
  let dirty = false;
  // New activity cancels a pending "closing soon" warning, so it can be sent again later.
  if (ticket.inactiveWarnedAt) {
    delete ticket.inactiveWarnedAt;
    dirty = true;
  }
  if (now - lastActivityOf(ticket) >= 60_000) {
    ticket.lastActivity = now;
    dirty = true;
  }
  if (dirty) store.save();
}

// Counts any human message in a ticket channel as activity, so an active conversation is
// never closed by the inactivity timer.
function register(client) {
  client.on(Events.MessageCreate, (message) => {
    if (!message.guild || message.author?.bot) return;
    const channelId = message.channelId ?? message.channel?.id;
    touchTicket(message.guild.id, channelId);

    // A staff member answering cancels the pending AI escalation: a human is already on it.
    const ticket = store.data.guilds[message.guild.id]?.tickets?.[channelId];
    if (!ticket || ticket.staffReplied || ticket.escalatedAt) return;
    if (message.member?.permissions?.has(PermissionFlagsBits.ManageMessages)) {
      ticket.staffReplied = true;
      store.save();
    }
  });
}

// Returns the user's still-open ticket channels, optionally limited to one category.
// Drops tickets whose channel was deleted by hand.
async function openTickets(guild, userId, type) {
  const settings = store.guild(guild.id);
  const open = [];
  let cleaned = false;
  for (const [channelId, ticket] of Object.entries(settings.tickets)) {
    if (ticket.userId !== userId) continue;
    if (type && ticket.type !== type) continue;

    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (channel) {
      open.push(channel);
      continue;
    }

    delete settings.tickets[channelId]; // channel was deleted by hand
    cleaned = true;
  }
  if (cleaned) store.save();
  return open;
}

async function createTicket(guild, user, type, client, description = null, reportCategory = null) {
  if (!TICKET_TYPES[type]) {
    return {
      blocked: true,
      reply: 'That ticket category is no longer available. Use the latest panel and pick **Help**, **Bug report** or **Partnership**.',
    };
  }

  const open = await openTickets(guild, user.id, type);
  if (open.length >= MAX_TICKETS_PER_CATEGORY) {
    const links = open.map((channel) => `${TICKET_TYPES[type].emoji} ${channel}`).join('\n');
    return {
      blocked: true,
      reply: `You already have **${open.length}/${MAX_TICKETS_PER_CATEGORY}** open tickets in the **${TICKET_TYPES[type].label}** category.\n${links}`,
    };
  }

  const category = await getTicketCategory(guild);
  const slug =
    user.username
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'user';

  const staffRoles = guild.roles.cache.filter(
    (role) => role.id !== guild.id && STAFF_PERMISSIONS.some((perm) => role.permissions.has(perm)),
  );

  const channel = await guild.channels.create({
    name: `${type}-${slug}`.slice(0, 100),
    type: ChannelType.GuildText,
    parent: category.id,
    topic: `${TICKET_TYPES[type].label} ticket opened by ${user.username} (${user.id})`,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: user.id, allow: TICKET_USER_PERMISSIONS },
      {
        id: guild.client.user.id,
        allow: [...TICKET_USER_PERMISSIONS, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages],
      },
      ...staffRoles.map((role) => ({ id: role.id, allow: TICKET_USER_PERMISSIONS })),
    ],
  });

  const now = Date.now();
  store.guild(guild.id).tickets[channel.id] = {
    userId: user.id,
    type,
    channelName: channel.name,
    username: user.username,
    description: description ?? null,
    reportCategory: reportCategory ?? null,
    createdAt: now,
    lastActivity: now,
    priority: 'normal',
    aiEvaluated: false,
    escalatedAt: null,
    priorityDueAt: now + PRIORITY_AFTER_MS,
    escalationDueAt: now + ESCALATE_AFTER_MS,
    staffReplied: false,
    aiMessages: 0,
  };
  store.save();

  const info = TICKET_TYPES[type];
  const prio = PRIORITIES.normal;
  activity.record(guild.id, {
    kind: 'ticket_opened',
    title: 'Ticket opened',
    detail: `**Channel:** ${channel.name}\n**Type:** ${info.label}\n**Priority:** ${prio.label}\n**Opened by:** <@${user.id}>`,
    userId: user.id,
    meta: { channelId: channel.id, type, channelName: channel.name, priority: 'normal' },
  });
  const controls = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket:claim')
      .setLabel('Claim')
      .setEmoji('🙋')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('ticket:close')
      .setLabel('Close ticket')
      .setEmoji('🔒')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('ticket:human')
      .setLabel('Talk to a human')
      .setEmoji('👤')
      .setStyle(ButtonStyle.Secondary),
  );

  await channel.send({
    content: `<@${user.id}>`,
    embeds: [
      makeEmbed(
        'info',
        `${info.emoji} ${info.label} ticket — ${prio.emoji} ${prio.label}`,
        `Thanks for opening a ticket, <@${user.id}>.\n${
          description
            ? `**Your report:**\n${description}\n\n`
            : ''
        }Describe your request in as much detail as you can. I'll take a first look and, if I can't resolve it, you can use the **Talk to a human** button to bring in our support team.\n\n**Priority:** ${prio.label}`,
      ),
    ],
    components: [controls],
  });

  // The AI gets the first word: it introduces itself and offers help before any staff steps in.
  // Escalation itself is handled by the ticket scheduler, so it survives a restart.
  await sendAiIntroduction(client, channel, guild, user);

  return channel;
}

// Sends the AI's first message in a fresh ticket: it greets the user and offers to help,
// so the ticket never feels empty while staff have not picked it up yet.
async function sendAiIntroduction(client, channel, guild, user) {
  try {
    const ticket = store.guild(guild.id).tickets[channel.id];
    if (!ticket) return; // closed meanwhile
    const info = TICKET_TYPES[ticket.type];

    // Partnership tickets: the AI does not try to resolve, it only greets and hands over.
    if (AI_CANNOT_RESOLVE.has(ticket.type)) {
      await channel
        .send({
          content: `<@${user.id}>`,
          embeds: [
            makeEmbed(
              'info',
              'Support assistant',
              `Hello <@${user.id}>, a member of the support team will handle your partnership request. Thank you for waiting, someone will get back to you.`
            ),
          ],
        })
        .catch(() => {});
      ticket.aiMessages = (ticket.aiMessages ?? 0) + 1;
      store.save();
      return;
    }

    // Report tickets: the report itself (storage + optional GitHub issue) is handled by
    // /report before the ticket opens; the assistant only greets and hands over.
    if (ticket.type === 'report') {
      await channel
        .send({
          content: `<@${user.id}>`,
          embeds: [
            makeEmbed(
              'info',
              'Support assistant',
              `Hello <@${user.id}>, your report has been recorded and a member of the team will review it. Thank you for waiting, someone will get back to you.`
            ),
          ],
        })
        .catch(() => {});
      ticket.aiMessages = (ticket.aiMessages ?? 0) + 1;
      store.save();
      return;
    }

    // Help tickets: before the user describes anything, the assistant offers 2-3
    // likely solutions based on the initial report, so the user can pick one
    // instead of typing a long explanation.
    const answer = await ai.classify(
      `You are the ScoutBot support assistant. A new ${info.label.toLowerCase()} ticket was just opened in this channel by <@${user.id}>. Introduce yourself, greet them and suggest 2-3 possible solutions or things to check before they describe their issue in detail (e.g. restart, check permissions, check the status page). Keep it short and friendly. Say you will help right away and that a human will take over if needed. Reply only with your greeting message and suggestions, nothing else.`
    );
    await channel
      .send({ content: `<@${user.id}>`, embeds: [makeEmbed('info', 'Support assistant', answer)] })
      .catch(() => {});
    ticket.aiMessages = (ticket.aiMessages ?? 0) + 1;
    store.save();
  } catch (err) {
    console.error('AI ticket introduction failed:', err.message);
  }
}

// Asks the AI to read the conversation and judge it. Returns { resolved, priority }.
// Uses a raw model call (no persona, no tools, no budget) so the verdict comes back
// as the two requested lines instead of a support-style answer.
async function aiEvaluates(client, guild, channel, ticket) {
  const messages = await fetchAllMessages(channel);
  const transcript = messages
    .map((m) => `[${m.author.username}] ${(m.content || '[media/embed]').slice(0, 500)}`)
    .join('\n')
    .slice(-8000);

  const verdict = await ai.callModel(
    'You are a ticket triage assistant. Read the conversation and answer with exactly two lines and nothing else:\n1. RESOLVED or ESCALATE\n2. PRIORITY: LOW | NORMAL | HIGH | URGENT\nURGENT = blocker, payment or data loss. HIGH = feature not working. NORMAL = question or how-to. LOW = suggestion or small talk.\nDo not add any greeting, explanation or markdown.',
    [{ role: 'user', content: `Conversation so far:\n\n${transcript}` }],
    { maxTokens: 256, effort: 'low', tools: null, skipBudget: true }
  );

  return parseVerdict(verdict, ticket.priority || 'normal');
}

// Applies a new priority to a ticket. Only announced when it is not the default anymore, so a
// normal ticket stays quiet while an urgent one is visible immediately.
async function applyPriority(client, guild, channel, ticket, priority, { silent = false } = {}) {
  if (!PRIORITIES[priority]) return false;
  const previous = ticket.priority ?? 'normal';
  if (previous === priority) return false;
  ticket.priority = priority;
  store.save();

  if (silent) return true;
  const info = PRIORITIES[priority];
  await channel
    .send({
      embeds: [
        makeEmbed(
          'info',
          `Priority set to ${info.emoji} ${info.label}`,
          priority === 'low'
            ? 'This ticket was rated as low priority by the assistant.'
            : 'The assistant rated this ticket higher based on the conversation.',
        ),
      ],
    })
    .catch(() => {});

  activity.record(guild.id, {
    kind: 'ticket_priority',
    title: 'Ticket priority changed',
    detail: `**Channel:** ${channel.name}\n**From:** ${previous}\n**To:** ${priority}`,
    userId: ticket.userId,
    meta: { channelId: channel.id, from: previous, to: priority },
  });
  return true;
}

// Pings the main support roles configured in SUPPORT_ROLE_IDS.
async function escalateTicket(client, guild, channel, ticket) {
  if (ticket.escalatedAt) return;
  ticket.escalatedAt = Date.now();
  ticket.aiEvaluated = true;
  store.save();

  // Only ping roles that still exist, so a removed role never shows as a raw ID.
  const roles = (config.supportRoleIds ?? []).filter((id) => guild.roles.cache.has(id));
  const mentions = roles.length ? roles.map((id) => `<@&${id}>`).join(' ') : '';
  await channel.send({
    content: mentions || null,
    embeds: [
      makeEmbed(
        'warn',
        'Ticket escalated — support needed',
        `The assistant could not resolve this ticket on its own, a human should take over.\n**User:** <@${ticket.userId}>\n**Type:** ${TICKET_TYPES[ticket.type]?.label ?? ticket.type}\n**Priority:** ${PRIORITIES[ticket.priority ?? 'normal'].emoji} ${PRIORITIES[ticket.priority ?? 'normal'].label}`,
      ),
    ],
  }).catch(() => {});

  activity.record(guild.id, {
    kind: 'ticket_escalated',
    title: 'Ticket escalated',
    detail: `**Channel:** ${channel.name}\n**User:** <@${ticket.userId}>\n**Type:** ${TICKET_TYPES[ticket.type]?.label ?? ticket.type}`,
    userId: ticket.userId,
    meta: { channelId: channel.id, type: ticket.type, escalatedAt: ticket.escalatedAt },
  });
}

// User clicks "Talk to a human": pings the support roles and marks the ticket as
// human-requested so the AI stops replying in it.
async function requestHuman(interaction) {
  const { channel, guild, user } = interaction;
  const settings = store.guild(guild.id);
  const ticket = settings.tickets[channel.id];
  if (!ticket) return fail(interaction, 'This channel is not an open ticket.');

  // Only the ticket owner can request a human.
  if (user.id !== ticket.userId) {
    return fail(interaction, 'Only the ticket owner can request a human.');
  }

  if (ticket.humanRequested) {
    return fail(interaction, 'A human has already been requested for this ticket.');
  }

  ticket.humanRequested = true;
  ticket.escalatedAt = Date.now();
  store.save();

  const roles = (config.supportRoleIds ?? []).filter((id) => guild.roles.cache.has(id));
  const mentions = roles.length ? roles.map((id) => `<@&${id}>`).join(' ') : '';

  await interaction.reply({
    content: mentions || 'Support team notified.',
    embeds: [
      makeEmbed(
        'warn',
        'Talk to a human requested',
        `<@${user.id}> asked to speak with a human. The support team has been notified.\n**Type:** ${TICKET_TYPES[ticket.type]?.label ?? ticket.type}\n**Priority:** ${PRIORITIES[ticket.priority ?? 'normal'].emoji} ${PRIORITIES[ticket.priority ?? 'normal'].label}`,
      ),
    ],
  });

  activity.record(guild.id, {
    kind: 'ticket_human_requested',
    title: 'Human requested in ticket',
    detail: `**Channel:** ${channel.name}\n**User:** <@${user.id}>\n**Type:** ${TICKET_TYPES[ticket.type]?.label ?? ticket.type}`,
    userId: user.id,
    meta: { channelId: channel.id, type: ticket.type, requestedAt: ticket.escalatedAt },
  });
}

// Called by the scheduler. One phase per ticket: the assistant rates the priority a couple of
// minutes in. Timestamps live in the store so a restart never loses or repeats a step.
// Escalation is now manual via the "Talk to a human" button only.
async function evaluateDueTickets(client) {
  for (const [guildId, data] of Object.entries(store.data.guilds)) {
    const tickets = data?.tickets ?? {};
    if (!Object.keys(tickets).length) continue;
    const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) continue;

    for (const [channelId, ticket] of Object.entries(tickets)) {
      // Skip tickets where a human was requested or staff already replied.
      if (ticket.humanRequested || ticket.staffReplied) continue;
      // Report tickets are handed over to staff, so there is no priority to rate.
      if (ticket.type === 'report') continue;
      const now = Date.now();

      // Tickets created before this feature existed start their clocks now instead of
      // escalating immediately on the first tick after a restart.
      if (ticket.priorityDueAt === undefined) ticket.priorityDueAt = now + PRIORITY_AFTER_MS;

      const priorityDue = !ticket.priorityRated && now >= ticket.priorityDueAt;
      if (!priorityDue) continue;

      const channel = await guild.channels.fetch(channelId).catch(() => null);
      if (!channel) continue;

      let verdict = null;
      try {
        verdict = await aiEvaluates(client, guild, channel, ticket);
      } catch (err) {
        console.error('AI ticket evaluation failed for ' + channelId + ':', err.message);
      }

      // The rating is kept even when the model call fails, so one ticket is never rated twice.
      if (priorityDue) {
        ticket.priorityRated = true;
        ticket.priorityDueAt = null;
        if (verdict) await applyPriority(client, guild, channel, ticket, verdict.priority).catch(() => {});
        store.save();
      }
    }
  }
}

// Fetches every message in the channel, oldest first (Discord returns at most 100 per request).
async function fetchAllMessages(channel) {
  const all = [];
  let before;
  for (;;) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    all.push(...batch.values());
    if (batch.size < 100) break;
    before = batch.last().id;
  }
  return all.reverse();
}

// Writes the full ticket history to data/transcripts/<channel>-<id>.txt and returns the file path and name.
async function saveTranscript(channel, ticket, closedBy) {
  const messages = await fetchAllMessages(channel);
  const pinned = await channel.messages.fetchPinned().catch(() => new Map());
  const pinnedIds = new Set(pinned.keys());
  const header = [
    `Ticket: #${channel.name} (${channel.id})`,
    `Type: ${TICKET_TYPES[ticket.type]?.label ?? ticket.type}`,
    `Opened by: ${ticket.userId}`,
    `Opened at: ${new Date(ticket.createdAt).toISOString()}`,
    ...(ticket.claimedBy ? [`Claimed by: ${ticket.claimedBy}`] : []),
    `Closed by: ${closedBy.username} (${closedBy.id})`,
    `Closed at: ${new Date().toISOString()}`,
    `Messages: ${messages.length}`,
    ...(pinned.size ? [`Pinned: ${pinned.size}`] : []),
    '-'.repeat(60),
  ];
  const lines = messages.map((message) => {
    const text = (message.content || '[no text]').replace(/\n/g, '\n    ');
    const embeds = message.embeds.length ? ` [embeds: ${message.embeds.length}]` : '';
    const files = [...message.attachments.values()].map((file) => file.url);
    const attachments = files.length ? ` [attachments: ${files.join(', ')}]` : '';
    const pin = pinnedIds.has(message.id) ? ' 📌' : '';
    return `[${message.createdAt.toISOString()}] ${message.author.username}: ${text}${pin}${embeds}${attachments}`;
  });

  const name = `${channel.name}-${channel.id}.txt`;
  fs.mkdirSync(config.transcriptDir, { recursive: true });
  const filePath = path.join(config.transcriptDir, name);
  fs.writeFileSync(filePath, [...header, ...lines].join('\n') + '\n', 'utf8');

  // A small JSON sidecar lets the dashboard list and filter transcripts without parsing the
  // plain-text log every time. Older transcripts are still read from their header as a fallback.
  const meta = {
    name,
    channelName: channel.name,
    channelId: channel.id,
    type: ticket.type,
    typeLabel: TICKET_TYPES[ticket.type]?.label ?? ticket.type,
    userId: ticket.userId,
    claimedBy: ticket.claimedBy ?? null,
    closedById: closedBy?.id ?? null,
    closedByName: closedBy?.username ?? 'unknown',
    createdAt: ticket.createdAt,
    closedAt: Date.now(),
    messages: messages.length,
    pinned: pinned.size,
  };
  try {
    fs.writeFileSync(path.join(config.transcriptDir, name.replace(/\.txt$/, '.json')), JSON.stringify(meta, null, 2));
  } catch (err) {
    console.error('Transcript metadata failed:', err.message);
  }

  // Structured messages keep mentions and attachments intact so the dashboard can render them
  // properly instead of showing raw IDs and URLs.
  const structured = messages.map((message) => ({
    at: message.createdAt.toISOString(),
    author: message.author.username,
    authorId: message.author.id ?? null,
    text: message.content || '',
    pinned: pinnedIds.has(message.id),
    embeds: message.embeds.length,
    attachments: [...message.attachments.values()].map((file) => ({
      url: file.url,
      name: file.name ?? null,
      contentType: file.contentType ?? null,
    })),
    mentions: [...message.mentions.users.values()].map((user) => ({ id: user.id, name: user.username })),
  }));
  try {
    fs.writeFileSync(path.join(config.transcriptDir, name.replace(/\.txt$/, '.messages.json')), JSON.stringify(structured));
  } catch (err) {
    console.error('Transcript messages failed:', err.message);
  }
  return { path: filePath, name, meta };
}

// Closes a ticket channel once, whichever path asked (button, command or the inactivity
// scheduler). The transcript is written first and then delivered to the activity-log channel
// and to the opener's DMs; if neither destination accepts it, the owner is alerted so the
// history is never silently lost.
async function closeTicketChannel(client, guild, channel, ticket, closedBy, reason = null) {
  if (closing.has(channel.id)) return false;
  closing.add(channel.id);
  try {
    const settings = store.guild(guild.id);
    const transcript = await saveTranscript(channel, ticket, closedBy).catch((err) => {
      console.error('Transcript failed:', err);
      return null;
    });
    delete settings.tickets[channel.id];
    store.save();

    activity.record(guild.id, {
      kind: 'ticket_closed',
      title: 'Ticket closed',
      detail: `**Channel:** ${channel.name}\n**Type:** ${TICKET_TYPES[ticket.type]?.label ?? ticket.type}\n**Opened by:** <@${ticket.userId}>\n**Closed by:** ${closedBy?.username ?? 'staff'}${reason ? `\n**Reason:** ${reason}` : ''}`,
      userId: ticket.userId,
      meta: {
        channelId: channel.id,
        type: ticket.type,
        transcript: transcript?.name ?? null,
        openedAt: ticket.createdAt,
        closedById: closedBy?.id ?? null,
        reason: reason ?? null,
      },
    });

    const transcriptFiles = () =>
      transcript ? [new AttachmentBuilder(transcript.path, { name: transcript.name })] : [];
    const reasonLine = reason ? `\n**Reason:** ${reason}` : '';
    const closedByLine = closedBy?.id === client.user?.id
      ? 'ScoutBot (automatic)'
      : `<@${closedBy.id}>`;

    const logged = await sendLog(guild, {
      embeds: [
        makeEmbed(
          'info',
          'Ticket closed',
          `**Channel:** ${channel.name}\n**Type:** ${TICKET_TYPES[ticket.type]?.label ?? ticket.type}\n**Opened by:** <@${ticket.userId}>\n**Closed by:** ${closedByLine}${reasonLine}`,
        ),
      ],
      files: transcriptFiles(),
    });

    // Notify any external integration (GitHub/Trello/Notion...) that the ticket closed.
    webhook.sendTicketWebhook(guild, ticket, {
      closedBy,
      reason,
      transcript: transcript ? { name: transcript.name, url: transcript.path } : null,
    }).catch(() => {});

    let delivered = false;
    const opener = await client.users.fetch(ticket.userId).catch(() => null);
    if (opener) {
      delivered = await opener
        .send({
          content: `Your ${TICKET_TYPES[ticket.type]?.label ?? ''} ticket in **${guild.name}** was closed${reason ? ` (${reason.replace(/\.$/, '')})` : ''}. Here is the transcript.`,
          files: transcriptFiles(),
        })
        .then(() => true)
        .catch(() => false);

      // A short feedback form follows the transcript, so the rating always reaches the log channel.
      await opener
        .send({
          content: `How was your **${TICKET_TYPES[ticket.type]?.label ?? ''}** ticket handled? Rate your experience from 1 to 5 stars.`,
          components: [feedbackRow(ticket, guild.id)],
        })
        .catch(() => {});
    }

    if (!logged && !delivered) {
      await health.alertOwner(
        'Ticket transcript could not be delivered',
        `Ticket **${channel.name}** in **${guild.name}** was closed, but neither the log channel nor the opener's DMs accepted the transcript. It is stored at \`${transcript?.path ?? 'unknown'}\`.`,
        { key: 'ticket-transcript' },
      ).catch(() => {});
    }

    await channel
      .send({ embeds: [makeEmbed('warn', 'Ticket closed', reason || `Closed by ${closedBy?.username ?? 'staff'}.`)] })
      .catch(() => {});
    setTimeout(() => {
      channel.delete(`Ticket closed by ${closedBy?.username ?? 'staff'}`).catch(() => {});
    }, 5000);
    return true;
  } finally {
    closing.delete(channel.id);
  }
}

async function closeTicket(interaction) {
  const { channel, guild, user } = interaction;
  const settings = store.guild(guild.id);
  const ticket = settings.tickets[channel.id];
  if (!ticket) return fail(interaction, 'This channel is not an open ticket.');

  const isStaff = interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages) ?? false;
  if (user.id !== ticket.userId && !isStaff) {
    return fail(interaction, 'Only the ticket owner or staff can close this ticket.');
  }

  if (closing.has(channel.id)) return fail(interaction, 'This ticket is already closing.');

  await interaction.reply({ embeds: [makeEmbed('warn', 'Closing ticket', 'This ticket will be deleted in 5 seconds.')] });
  await closeTicketChannel(guild.client, guild, channel, ticket, user);
}

// Closes every ticket with no message for the configured inactivity delay, including tickets
// that were idle while the bot was offline. The channel, transcript and DM flow is identical to
// a manual close.
async function closeInactiveTickets(client) {
  for (const [guildId, data] of Object.entries(store.data.guilds)) {
    const tickets = data?.tickets ?? {};
    if (!Object.keys(tickets).length) continue;
    const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) continue;
    const hours = inactiveCloseHours(guildId);
    const threshold = hours * 60 * 60 * 1000;
    const noticeHours = Math.min(inactiveNoticeHours(guildId), hours);
    const noticeMs = noticeHours * 60 * 60 * 1000;

    for (const channelId of Object.keys(tickets)) {
      const ticket = store.data.guilds[guildId]?.tickets?.[channelId];
      if (!ticket) continue;
      const idle = Date.now() - lastActivityOf(ticket);
      const dueWarning = noticeMs > 0 && !ticket.inactiveWarnedAt && idle >= threshold - noticeMs;
      if (idle < threshold && !dueWarning) continue;

      const channel = await guild.channels.fetch(channelId).catch(() => null);
      if (!channel) {
        delete store.guild(guildId).tickets[channelId]; // deleted by hand
        store.save();
        continue;
      }

      // Not due yet: post the advance notice once, then wait for the real deadline.
      if (idle < threshold) {
        const remaining = Math.max(1, Math.ceil((threshold - idle) / 3_600_000));
        ticket.inactiveWarnedAt = Date.now();
        store.save();
        await channel.send({
          embeds: [makeEmbed(
            'warn',
            'Ticket closing soon',
            `This ticket will close automatically in about ${remaining} hour${remaining === 1 ? '' : 's'} unless someone replies here. Send a message to keep it open.`,
          )],
        }).catch((err) => console.error('Ticket warning failed for ' + channelId + ':', err.message));
        continue;
      }

      const reason = `Automatically closed after ${Math.round(hours)} hours of inactivity.`;
      await closeTicketChannel(client, guild, channel, ticket, client.user, reason)
        .catch((err) => console.error('Auto-close failed for ' + channelId + ':', err.message));
    }
  }
}

function startScheduler(client) {
  const closeTick = () => closeInactiveTickets(client).catch((err) => console.error('Ticket scheduler failed:', err.message));
  const evalTick = () => evaluateDueTickets(client).catch((err) => console.error('Ticket evaluation failed:', err.message));
  setTimeout(() => { closeTick(); evalTick(); }, 60_000); // let the guild cache fill after login
  setInterval(closeTick, TICKET_CHECK_EVERY_MS);
  setInterval(evalTick, TICKET_EVAL_EVERY_MS);
}

// Staff press Claim to take a ticket. Pressing it again (by the same staff member) releases it.
async function claimTicket(interaction) {
  const { channel, guild, user } = interaction;
  const settings = store.guild(guild.id);
  const ticket = settings.tickets[channel.id];
  if (!ticket) return fail(interaction, 'This channel is not an open ticket.');

  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
    return fail(interaction, 'Only staff can claim tickets.');
  }

  if (ticket.claimedBy === user.id) {
    delete ticket.claimedBy;
    delete ticket.claimedAt;
    store.save();
    return interaction.reply({ embeds: [makeEmbed('info', 'Claim released', `<@${user.id}> released this ticket.`)] });
  }

  if (ticket.claimedBy) {
    return fail(interaction, `This ticket is already claimed by <@${ticket.claimedBy}>.`);
  }

  ticket.claimedBy = user.id;
  ticket.claimedAt = Date.now();
  ticket.lastActivity = Date.now();
  store.save();
  return interaction.reply({ embeds: [makeEmbed('success', 'Ticket claimed', `<@${user.id}> is handling this ticket.`)] });
}

// Handles the 1-5 star buttons sent in the opener's DM after a ticket closes. The rating is stored
// on the guild record and posted to the activity log.
async function handleTicketFeedback(interaction) {
  const [, , guildId, type, openerId, ratingRaw] = interaction.customId.split(':');
  if (interaction.user.id !== openerId) {
    return interaction.reply({ content: 'This feedback form is not for you.', flags: MessageFlags.Ephemeral });
  }
  const rating = Number(ratingRaw);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return interaction.reply({ content: 'That rating is not valid.', flags: MessageFlags.Ephemeral });
  }

  const guild = interaction.client.guilds.cache.get(guildId)
    ?? await interaction.client.guilds.fetch(guildId).catch(() => null);

  // The rating is stored even if the guild is not cached, so feedback is never lost.
  const settings = store.guild(guildId);
  settings.feedback ??= [];
  settings.feedback.push({ userId: openerId, type, rating, at: Date.now() });
  if (settings.feedback.length > 500) settings.feedback.splice(0, settings.feedback.length - 500);
  store.save();

  activity.record(guildId, {
    kind: 'feedback',
    title: 'Ticket feedback',
    detail: `**Member:** <@${openerId}>\n**Category:** ${TICKET_TYPES[type]?.label ?? type}\n**Rating:** ${rating}/5`,
    userId: openerId,
    meta: { type, rating },
  });

  if (guild) {
    const label = TICKET_TYPES[type]?.label ?? type;
    const stars = '⭐'.repeat(rating) + '☆'.repeat(5 - rating);
    await sendLog(guild, {
      embeds: [
        makeEmbed(
          'info',
          'Ticket feedback',
          `**Member:** <@${openerId}>\n**Category:** ${label}\n**Rating:** ${stars} (${rating}/5)`,
        ),
      ],
    });
  }

  return interaction.update({
    content: `Thank you for your feedback: ${'⭐'.repeat(rating)} (${rating}/5).`,
    embeds: [],
    components: [],
  });
}

module.exports = {
  TICKET_TYPES,
  MAX_TICKETS_PER_CATEGORY,
  inactiveCloseMs,
  inactiveCloseHours,
  buildPanel,
  openTickets,
  createTicket,
  closeTicket,
  closeTicketChannel,
  closeInactiveTickets,
  touchTicket,
  register,
  startScheduler,
  claimTicket,
  requestHuman,
  handleTicketFeedback,
};
