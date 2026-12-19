const { MessageFlags, ChannelType, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const store = require('../storage');
const { buildPanel } = require('../tickets');
const { welcomeConfig } = require('../welcome');
const { fail, hasPerm, makeEmbed } = require('../utils');

function settings() {
  return (store.data.settings ??= {});
}

const WELCOME_THEMES = ['claude', 'gpt', 'gemini', 'grok', 'muse'];

module.exports = {
  // One generalized /setup command: pass any of the options to change them all at once, or run
  // it with no options to review the current server setup.
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Configure ScoutBot (set any options in one go, or run empty to view the current setup)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addChannelOption((option) => option.setName('logs').setDescription('Moderation and ticket log channel').addChannelTypes(ChannelType.GuildText))
    .addChannelOption((option) => option.setName('ai').setDescription('Channel where every message is answered by the AI').addChannelTypes(ChannelType.GuildText))
    .addChannelOption((option) => option.setName('commits').setDescription('Channel for ScoutBot commit announcements').addChannelTypes(ChannelType.GuildText))
    .addChannelOption((option) => option.setName('updates').setDescription('Channel for ScoutCode release announcements').addChannelTypes(ChannelType.GuildText))
    .addRoleOption((option) => option.setName('update_ping').setDescription('Role pinged on each release in the updates channel'))
    .addRoleOption((option) => option.setName('autorole').setDescription('Role given to members when they join'))
    .addChannelOption((option) => option.setName('welcome').setDescription('Channel for join welcomes and leave farewells').addChannelTypes(ChannelType.GuildText))
    .addBooleanOption((option) => option.setName('leave').setDescription('Post a farewell when someone leaves'))
    .addBooleanOption((option) => option.setName('welcome_dm').setDescription('Also send the welcome card to the member in DM'))
    .addStringOption((option) => option.setName('theme').setDescription('Welcome card theme').addChoices(
      ...WELCOME_THEMES.map((theme) => ({ name: theme, value: theme })),
    ))
    .addBooleanOption((option) => option.setName('post_panel').setDescription('Post the ticket panel in the current channel')),

  guildOnly: true,

  async execute(interaction) {
    if (!hasPerm(interaction, PermissionFlagsBits.ManageGuild)) {
      return fail(interaction, 'You need the Manage Server permission to use this command.');
    }

    const guild = store.guild(interaction.guild.id);
    const current = settings();
    const welcome = welcomeConfig(interaction.guild.id);

    const logs = interaction.options.getChannel('logs');
    const ai = interaction.options.getChannel('ai');
    const commits = interaction.options.getChannel('commits');
    const updates = interaction.options.getChannel('updates');
    const updatePing = interaction.options.getRole('update_ping');
    const autorole = interaction.options.getRole('autorole');
    const welcomeChannel = interaction.options.getChannel('welcome');
    const leave = interaction.options.getBoolean('leave');
    const dm = interaction.options.getBoolean('welcome_dm');
    const theme = interaction.options.getString('theme');
    const postPanel = interaction.options.getBoolean('post_panel');

    const changed = Boolean(logs || ai || commits || updates || updatePing || autorole || welcomeChannel || leave !== null || dm !== null || theme || postPanel);
    const changes = [];

    if (logs) {
      guild.logChannelId = logs.id;
      changes.push(`Logs → ${logs}`);
    }
    if (ai) {
      current.aiChannelId = ai.id;
      changes.push(`AI channel → ${ai}`);
    }
    if (commits) {
      current.botRepoChannelId = commits.id;
      changes.push(`Commit channel → ${commits}`);
    }
    if (updates) {
      current.updateChannelId = updates.id;
      changes.push(`Updates channel → ${updates}`);
    }
    if (updatePing) {
      current.updatePingRoleId = updatePing.id;
      changes.push(`Release ping role → ${updatePing}`);
    }
    if (autorole) {
      current.autoRoleId = autorole.id;
      changes.push(`Auto-role → ${autorole}`);
    }
    if (welcomeChannel) {
      welcome.channelId = welcomeChannel.id;
      changes.push(`Welcome channel → ${welcomeChannel}`);
    }
    if (leave !== null) {
      welcome.leaveEnabled = leave;
      changes.push(leave ? 'Leave farewells on' : 'Leave farewells off');
    }
    if (dm !== null) {
      welcome.dmEnabled = dm;
      changes.push(dm ? 'Welcome DMs on' : 'Welcome DMs off');
    }
    if (theme && WELCOME_THEMES.includes(theme)) {
      welcome.theme = theme;
      changes.push(`Welcome theme → \`${theme}\``);
    }

    if (changed) store.save();

    // No option supplied: show the current setup instead of changing anything.
    if (!changed) {
      const mention = (id) => id ? `<#${id}>` : 'not set';
      const role = (id) => id ? `<@&${id}>` : 'not set';
      const welcomeSummary = welcome.enabled
        ? `${mention(welcome.channelId)}${welcome.leaveEnabled ? ' + leaves' : ''}${welcome.dmEnabled !== false ? ' + DM' : ''}`
        : 'disabled';
      return interaction.reply({
        embeds: [makeEmbed('info', 'Server setup', 'These settings belong to this ScoutBot installation.')
          .addFields(
            { name: 'Logs', value: mention(guild.logChannelId), inline: true },
            { name: 'AI', value: mention(current.aiChannelId), inline: true },
            { name: 'Commits', value: mention(current.botRepoChannelId), inline: true },
            { name: 'Updates', value: mention(current.updateChannelId), inline: true },
            { name: 'Release ping', value: role(current.updatePingRoleId), inline: true },
            { name: 'Auto-role', value: role(current.autoRoleId), inline: true },
            { name: 'Welcome', value: welcomeSummary, inline: true },
          )],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (postPanel) {
      await interaction.channel.send(buildPanel(interaction.guild));
      changes.push('Ticket panel posted');
    }

    return interaction.reply({
      embeds: [makeEmbed('success', 'Setup updated', changes.join('\n') || 'Nothing to change.')],
      flags: MessageFlags.Ephemeral,
    });
  },
};
