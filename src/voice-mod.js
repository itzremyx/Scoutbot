const store = require('./storage');
const activity = require('./activity');
const { makeEmbed, sendLog } = require('./utils');
const { PermissionFlagsBits } = require('discord.js');

const VOICE_JOIN_WINDOW_MS = 60_000;    // sliding window for join-spam detection
const VOICE_JOIN_THRESHOLD = 8;          // joins in the window = suspected raid/spam
const VOICE_SPEAK_WINDOW_MS = 60_000;    // sliding window for speak-spam detection
const VOICE_SPEAK_THRESHOLD = 45;        // seconds of speaking in the window = spam

// Short-lived sliding windows live in memory only: they would otherwise rewrite store.json
// on every voice event. Thresholds are persisted on the guild record (guild.voice).
const tracks = new Map();

function tracksOf(guildId, userId) {
  const key = `${guildId}:${userId}`;
  let entry = tracks.get(key);
  if (!entry) {
    entry = { joins: [], speak: [] };
    tracks.set(key, entry);
  }
  return { key, entry };
}

// Per-guild voice settings: guild.voice.modEnabled and the detection thresholds.
function guildVoice(guildId) {
  const settings = store.guild(guildId);
  settings.voice ??= {
    modEnabled: true,
    joinThreshold: VOICE_JOIN_THRESHOLD,
    joinWindowSeconds: VOICE_JOIN_WINDOW_MS / 1000,
    speakThresholdSeconds: VOICE_SPEAK_THRESHOLD,
  };
  return settings.voice;
}

// Records a user joining a voice channel for spam detection.
function trackJoin(guildId, userId, channelId) {
  const voice = guildVoice(guildId);
  const { entry } = tracksOf(guildId, userId);
  entry.joins.push({ at: Date.now(), channelId });
  prune(entry.joins, voice.joinWindowSeconds * 1000);
  return entry.joins.length >= voice.joinThreshold;
}

// Records a burst of voice activity for the same user. `seconds` is an estimate for one burst.
function trackSpeak(guildId, userId, seconds) {
  const voice = guildVoice(guildId);
  const { entry } = tracksOf(guildId, userId);
  entry.speak.push({ at: Date.now(), seconds });
  prune(entry.speak, voice.speakThresholdSeconds * 1000);
  const total = entry.speak.reduce((sum, s) => sum + s.seconds, 0);
  return total >= voice.speakThresholdSeconds;
}

function prune(list, windowMs) {
  const cutoff = Date.now() - windowMs;
  while (list.length && list[0].at < cutoff) list.shift();
}

// Disconnects a member from their voice channel (voice kick).
async function voiceKick(guild, member, reason, moderator) {
  if (!member || !member.voice.channel) return { ok: false, reason: 'not in voice' };

  await member.voice.disconnect(reason ?? 'Voice kick');
  activity.record(guild.id, {
    kind: 'voice_kick',
    title: 'Voice kick',
    detail: `**Member:** <@${member.id}>\n**Reason:** ${reason ?? 'none'}\n**By:** <@${moderator.id}>`,
    userId: member.id,
    meta: { moderatorId: moderator.id, reason, channelId: member.voice.channel.id },
  });
  return { ok: true };
}

// Server-deafens a member for a limited time (temporary voice mute).
async function voiceMute(guild, member, durationMs, reason, moderator) {
  if (!member) return { ok: false, reason: 'not found' };

  try {
    await member.voice.setDeaf(true, reason ?? 'Temporary voice mute');
  } catch (err) {
    return { ok: false, reason: err.message };
  }

  activity.record(guild.id, {
    kind: 'voice_mute',
    title: 'Voice mute (temporary)',
    detail: `**Member:** <@${member.id}>\n**Duration:** ${Math.round(durationMs / 1000)}s\n**Reason:** ${reason ?? 'none'}\n**By:** <@${moderator.id}>`,
    userId: member.id,
    meta: { moderatorId: moderator.id, durationMs, reason, until: Date.now() + durationMs },
  });

  setTimeout(() => {
    guild.members
      .fetch(member.id)
      .then((m) => m.voice.setDeaf(false, 'Temporary voice mute expired'))
      .catch(() => {});
  }, durationMs).unref();

  return { ok: true };
}

// Automatic voice spam detection. A member who joins channels too fast or hogs the mic
// gets a temporary voice mute (server deafen) and a log entry, without any staff action.
function register(client) {
  client.on('voiceStateUpdate', async (before, after) => {
    try {
      const guild = after.guild ?? before.guild;
      if (!guild || !after.member || after.member.user.bot) return;
      const voice = guildVoice(guild.id);
      if (!voice.modEnabled) return;

      // Staff and anyone able to mute others is never auto-muted.
      if (after.member.permissions?.has(PermissionFlagsBits.MuteMembers)) return;

      // Join-flood detection: several channel switches inside the sliding window.
      if (after.channelId && after.channelId !== before.channelId) {
        const flooded = trackJoin(guild.id, after.member.id, after.channelId);
        if (flooded) {
          await handleVoiceSpam(guild, after.member, 'joining voice channels too fast');
          return;
        }
      }

      // Mic-spam detection: self-mute toggles are a cheap proxy for rapid speaking bursts.
      if (before.selfMute !== after.selfMute && after.channelId) {
        const spamming = trackSpeak(guild.id, after.member.id, 10);
        if (spamming) {
          await handleVoiceSpam(guild, after.member, 'repeated voice activity');
        }
      }
    } catch (err) {
      console.error('Voice spam detection failed:', err.message);
    }
  });
}

async function handleVoiceSpam(guild, member, reasonText) {
  // Clear the track so the member is not muted again on every subsequent event.
  tracks.delete(`${guild.id}:${member.id}`);

  const bot = guild.client?.user;
  const muted = await voiceMute(guild, member, 5 * 60_000, `Automatic voice moderation: ${reasonText}`, bot ?? { id: 'ScoutBot' });
  activity.record(guild.id, {
    kind: 'voice_automod',
    title: 'Voice spam detected',
    detail: `**Member:** <@${member.id}>\n**Reason:** ${reasonText}\n**Action:** ${muted.ok ? 'temporary voice mute (5 min)' : `failed (${muted.reason})`}`,
    userId: member.id,
    meta: { reason: reasonText, muted: muted.ok },
  });
  await sendLog(guild, {
    embeds: [
      makeEmbed(
        'warn',
        'Voice spam detected',
        `<@${member.id}> was detected for **${reasonText}**.\n**Action:** ${
          muted.ok ? 'temporary voice mute (5 min)' : `could not mute (${muted.reason})`
        }`,
      ),
    ],
  }).catch(() => {});
}

module.exports = { guildVoice, trackJoin, trackSpeak, voiceKick, voiceMute, register };
