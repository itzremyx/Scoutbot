const { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const selfroles = require('../selfroles');
const store = require('../storage');
const { fail, makeEmbed, truncate } = require('../utils');

// Self-assignable roles menu: staff configure which roles members can give themselves,
// then publish a pick-your-roles panel. Roles that grant dangerous permissions are
// never offered, so members can never hand out moderation powers through it.
module.exports = {
  guildOnly: true,

  data: new SlashCommandBuilder()
    .setName('roles')
    .setDescription('Manage the self-assignable roles menu')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Add a role to the self-assignable menu')
        .addRoleOption((o) => o.setName('role').setDescription('Role to add').setRequired(true))
        .addStringOption((o) => o.setName('label').setDescription('Display label').setRequired(false).setMaxLength(100))
        .addStringOption((o) =>
          o.setName('description').setDescription('Short description').setRequired(false).setMaxLength(100),
        )
        .addStringOption((o) => o.setName('emoji').setDescription('Emoji').setRequired(false).setMaxLength(50)),
    )
    .addSubcommand((sub) =>
      sub.setName('remove').setDescription('Remove a role from the menu').addRoleOption((o) => o.setName('role').setDescription('Role to remove').setRequired(true)),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('List roles in the self-assignable menu'))
    .addSubcommand((sub) =>
      sub
        .setName('menu')
        .setDescription('Publish (or update) the role picker panel in this channel')
        .addChannelOption((o) => o.setName('channel').setDescription('Channel to post the panel in').setRequired(false)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('enable')
        .setDescription('Enable or disable the self-assignable roles menu')
        .addBooleanOption((o) => o.setName('state').setDescription('true = enabled, false = disabled').setRequired(true)),
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'add') {
      const role = interaction.options.getRole('role', true);
      if (selfroles.isForbidden(interaction.guild, role)) {
        return fail(interaction, `**${role.name}** grants moderation powers and cannot be self-assigned.`);
      }
      const label = interaction.options.getString('label') || null;
      const description = interaction.options.getString('description') || null;
      const emoji = interaction.options.getString('emoji') || null;
      const result = selfroles.addRole(interaction.guild.id, { id: role.id, label, description, emoji });
      if (result.error) return fail(interaction, result.error);
      return interaction.reply({
        embeds: [makeEmbed('success', 'Role added', `**${role.name}** can now be self-assigned.` + (label ? `\nLabel: ${label}` : '') + (description ? `\nDescription: ${description}` : ''))],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (sub === 'remove') {
      const role = interaction.options.getRole('role', true);
      const result = selfroles.removeRole(interaction.guild.id, role.id);
      if (result.error) return fail(interaction, result.error);
      return interaction.reply({ embeds: [makeEmbed('success', 'Role removed', `**${result.removed.label || role.name}** is no longer self-assignable.`)], flags: MessageFlags.Ephemeral });
    }

    if (sub === 'list') {
      const roles = selfroles.listRoles(interaction.guild.id);
      if (!roles.length) {
        return interaction.reply({ embeds: [makeEmbed('info', 'Self-assignable roles', 'No roles configured yet. Use `/roles add <role>` to add one.')], flags: MessageFlags.Ephemeral });
      }
      const lines = roles.map((entry) => {
        const role = interaction.guild.roles.cache.get(entry.id);
        return `• <@&${entry.id}>\` — ${entry.label || role?.name || 'deleted role'}${entry.description ? ` — ${truncate(entry.description, 60)}` : ''}`;
      });
      return interaction.reply({ embeds: [makeEmbed('info', `Self-assignable roles (${roles.length})`, lines.join('\n'))], flags: MessageFlags.Ephemeral });
    }

    if (sub === 'menu') {
      const channel = interaction.options.getChannel('channel') ?? interaction.channel;
      const result = await selfroles.publishMenu(interaction.guild, channel);
      if (result.error) return fail(interaction, result.error);
      return interaction.reply({ embeds: [makeEmbed('success', 'Role menu published', `Panel posted in <#${channel.id}>. Members can pick their roles there.`)], flags: MessageFlags.Ephemeral });
    }

    if (sub === 'enable') {
      const state = interaction.options.getBoolean('state', true);
      selfroles.selfRoleConfig(interaction.guild.id).enabled = state;
      store.save();
      return interaction.reply({ embeds: [makeEmbed('success', 'Menu ' + (state ? 'enabled' : 'disabled'), `Self-assignable roles are now ${state ? 'active' : 'inactive'}.`)], flags: MessageFlags.Ephemeral });
    }

    return fail(interaction, 'Unknown subcommand.');
  },
};
