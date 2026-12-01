const config = require('./config');

// Sends a payload to the external integration webhook configured in TICKET_WEBHOOK_URL.
// The endpoint may be a Slack/Trello/Notion automation, a Zapier/Make hook or any HTTP
// receiver: the body is plain JSON with a stable shape so an external workflow can map it.
//
// Shape:
//   { event, guild: {id,name}, ticket: {channelId,name,type,priority,openedBy,openedAt,closedBy,closedAt,reason},
//     transcript: {name,url|null}, summary }
//
// Failures are logged and swallowed: a third-party outage must never block a ticket close.
async function sendTicketWebhook(guild, ticket, { closedBy = null, reason = null, transcript = null } = {}) {
  const url = config.ticketWebhookUrl;
  if (!url) return { ok: false, skipped: true };

  const payload = {
    event: 'ticket.closed',
    guild: { id: guild.id, name: guild.name },
    ticket: {
      channelId: ticket.channelId ?? null,
      name: ticket.channelName ?? null,
      type: ticket.type ?? null,
      priority: ticket.priority ?? 'normal',
      openedBy: { id: ticket.userId, name: ticket.username ?? null },
      openedAt: ticket.createdAt ?? null,
      closedBy: closedBy ? { id: closedBy.id, name: closedBy.username ?? null } : null,
      closedAt: Date.now(),
      reason: reason ?? null,
    },
    transcript: {
      name: transcript?.name ?? null,
      url: transcript?.url ?? null,
    },
    summary: buildSummary(ticket, closedBy, reason),
  };

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Scoutbot',
        ...(config.ticketWebhookSecret ? { 'X-Scout-Signature': config.ticketWebhookSecret } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      console.error(`Ticket webhook: HTTP ${response.status} from ${new URL(url).host}`);
      return { ok: false, status: response.status };
    }
    return { ok: true, status: response.status };
  } catch (err) {
    console.error('Ticket webhook failed:', err.message);
    return { ok: false, error: err.message };
  }
}

function buildSummary(ticket, closedBy, reason) {
  const parts = [`${ticket.type ?? 'ticket'} ticket closed`];
  if (ticket.username) parts.push(`opened by ${ticket.username}`);
  if (ticket.priority) parts.push(`priority ${ticket.priority}`);
  if (closedBy?.username) parts.push(`closed by ${closedBy.username}`);
  if (reason) parts.push(`reason: ${reason}`);
  return parts.join(', ');
}

module.exports = { sendTicketWebhook };
