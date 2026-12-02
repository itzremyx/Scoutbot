const { ActionRowBuilder, StringSelectMenuBuilder } = require('discord.js');
const store = require('./storage');

// Self-assignable roles: a select menu listing roles members can give themselves.
// The list lives on the guild record (guild.selfRoles.roles = [{id, label, description, emoji}]),
// so staff can configure it with /roles and members pick from the published menu.
//
// Roles that are dangerous to hand out (Manage Server, Ban Members, Mute Members...) are never
// offered: the menu refuses any role the member cannot already manage, and staff must opt in.
const MAX_ROLES = 20;
const MAX_LABEL = 100;
const MAX_DESCRIPTION = 100;

// Permissions that must never be self-assignable.
const FORBIDDEN = [
  'Administrator',
  'ManageGuild',
  'ManageChannels',
  'ManageRoles',
  'ManageMessages',
  'ManageWebhooks',
  'ManageNicknames',
  'KickMembers',
  'BanMembers',
  'ModerateMembers',
  'MuteMembers',
  'MoveMembers',
];

function selfRoleConfig(guildId) {
  const guild = store.guild(guildId);
  guild.selfRoles ??= { roles: [], channelId: null, messageId: null, enabled: true };
  return guild.selfRoles;
}

function listRoles(guildId) {
  return selfRoleConfig(guildId).roles;
}

function addRole(guildId, { id, label = null, description = null, emoji = null }) {
  const cfg = selfRoleConfig(guildId);
  if (cfg.roles.some((role) => role.id === id)) return { error: 'That role is already in the menu.' };
  if (cfg.roles.length >= MAX_ROLES) return { error: `The menu can hold at most ${MAX_ROLES} roles.` };
  cfg.roles.push({
    id,
    label: label ? String(label).slice(0, MAX_LABEL) : null,
    description: description ? String(description).slice(0, MAX_DESCRIPTION) : null,
    emoji: emoji || null,
  });
  store.save();
  return { ok: true, roles: cfg.roles };
}

function removeRole(guildId, id) {
  const cfg = selfRoleConfig(guildId);
  const index = cfg.roles.findIndex((role) => role.id === id);
  if (index === -1) return { error: 'That role is not in the menu.' };
  const [removed] = cfg.roles.splice(index, 1);
  store.save();
  return { ok: true, removed };
}

function findRole(guildId, id) {
  return selfRoleConfig(guildId).roles.find((role) => role.id === id) ?? null;
}

// True when the role is too powerful to be handed out by members.
function isForbidden(guild, role) {
  if (!role) return true;
  if (role.permissions?.has('Administrator')) return true;
  return FORBIDDEN.some((permission) => role.permissions?.has(permission));
}

// Builds the select menu for the configured roles. Roles that no longer exist or that are too
// powerful are skipped, so a deleted role never breaks the menu.
function buildMenu(guild) {
  const cfg = selfRoleConfig(guild.id);
  const usable = cfg.roles.filter((entry) => {
    const role = guild.roles.cache.get(entry.id);
    return role && !isForbidden(guild, role);
  });

  const menu = new StringSelectMenuBuilder()
    .setCustomId('selfrole:select')
    .setPlaceholder('Pick the roles you want')
    .setMinValues(0)
    .setMaxValues(Math.min(usable.length, 25));

  for (const entry of usable) {
    const role = guild.roles.cache.get(entry.id);
    menu.addOptions({
      label: (entry.label || role.name).slice(0, 100),
      description: (entry.description || `Get the ${role.name} role`).slice(0, 100),
      value: entry.id,
      ...(entry.emoji ? { emoji: entry.emoji } : {}),
    });
  }

  return new ActionRowBuilder().addComponents(menu);
}

// Publishes (or updates) the role picker message in a channel.
async function publishMenu(guild, channel) {
  const cfg = selfRoleConfig(guild.id);
  if (!cfg.roles.length) return { error: 'Add at least one role to the menu first.' };

  const row = buildMenu(guild);
  if (!row.components[0].options.length) return { error: 'None of the configured roles are usable.' };

  if (cfg.channelId && cfg.messageId) {
    const existing = await guild.channels.fetch(cfg.channelId).catch(() => null);
    const message = existing?.isTextBased() ? await existing.messages.fetch(cfg.messageId).catch(() => null) : null;
    if (message) {
      await message.edit({ content: 'Pick the roles you want below. You can change them at any time.', components: [row] });
      cfg.channelId = channel.id;
      store.save();
      return { ok: true, message: message };
    }
  }

  const sent = await channel.send({
    content: 'Pick the roles you want below. You can change them at any time.',
    components: [row],
    allowedMentions: { parse: [] },
  });
  cfg.channelId = channel.id;
  cfg.messageId = sent.id;
  store.save();
  return { ok: true, message: sent };
}

// Applies a selection: adds the chosen roles and removes the ones that were unchecked.
async function applySelection(guild, user, roleIds) {
  const cfg = selfRoleConfig(guild.id);
  const member = await guild.members.fetch(user.id).catch(() => null);
  if (!member) return { error: 'You are not a member of this server.' };

  const available = cfg.roles
    .map((entry) => guild.roles.cache.get(entry.id))
    .filter((role) => role && !isForbidden(guild, role));
  const availableIds = new Set(available.map((role) => role.id));
  const wanted = roleIds.filter((id) => availableIds.has(id));

  const current = member.roles.cache;
  const toAdd = wanted.filter((id) => !current.has(id));
  const toRemove = available.filter((role) => !wanted.includes(role.id) && current.has(role.id));

  if (toAdd.length) await member.roles.add(toAdd, 'Self-assignable role menu').catch(() => {});
  if (toRemove.length) await member.roles.remove(toRemove, 'Self-assignable role menu').catch(() => {});

  return { ok: true, added: toAdd.length, removed: toRemove.length };
}

module.exports = {
  MAX_ROLES,
  FORBIDDEN,
  selfRoleConfig,
  listRoles,
  addRole,
  removeRole,
  findRole,
  isForbidden,
  buildMenu,
  publishMenu,
  applySelection,
};
