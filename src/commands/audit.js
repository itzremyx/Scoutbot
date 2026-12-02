const { PermissionFlagsBits, SlashCommandBuilder, MessageFlags } = require('discord.js');
const { EmbedBuilder } = require('discord.js');
const { auditGuild } = require('../audit');
const { fail, hasPerm, truncate } = require('../utils');

const AUDIT = PermissionFlagsBits.ManageGuild;

const TONE = {
  danger: { color: 0xed4245, emoji: '🔴', label: 'Critical' },
  warn: { color: 0xfee75c, emoji: '🟠', label: 'Warning' },
  info: { color: 0x5865f2, emoji: '🔵', label: 'Note' },
  ok: { color: 0x57f287, emoji: '🟢', label: 'OK' },
};

const MAX_PER_CHECK = 5;

function checkBlock(check) {
  const tone = TONE[check.severity] ?? TONE.info;
  const shown = check.items.slice(0, MAX_PER_CHECK).map((item) => `  › ${truncate(item.name ?? item.id ?? '?', 80)}`);
  const more = check.items.length > MAX_PER_CHECK ? `  › …and ${check.items.length - MAX_PER_CHECK} more` : '';
  const body = check.items.length ? `${shown.join('\n')}${more ? `\n${more}` : ''}` : `  › ${truncate(check.hint ?? 'All good.', 120)}`;
  return `${tone.emoji} **${check.label}** — ${check.items.length ? `${check.items.length}` : 'none'}\n${body}`;
}

module.exports = {
  guildOnly: true,

  data: new SlashCommandBuilder()
    .setName('audit')
    .setDescription('Audit the server for permission, configuration and hygiene problems')
    .addStringOption((option) =>
      option
        .setName('severity')
        .setDescription('Only show checks at one severity')
        .addChoices(
          { name: 'Critical', value: 'danger' },
          { name: 'Warning', value: 'warn' },
          { name: 'Note', value: 'info' },
          { name: 'All good', value: 'ok' },
        ),
    )
    .setDefaultMemberPermissions(AUDIT),

  async execute(interaction) {
    if (!hasPerm(interaction, AUDIT)) return fail(interaction, 'You need **Manage Server** to audit the server.');

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const only = interaction.options.getString('severity');
    const report = auditGuild(interaction.guild, { only: only ?? null });
    const tone = TONE[report.grade === 'poor' ? 'danger' : report.grade === 'fair' ? 'warn' : 'ok'] ?? TONE.ok;

    const header = [
      `**Score** — ${report.score}/100 (${report.grade})`,
      `**Findings** — ${report.counts.danger} critical · ${report.counts.warn} warning · ${report.counts.info} note`,
      `**Issues** — ${report.totalIssues} item(s) across ${report.checks.filter((c) => c.items.length).length} check(s)`,
    ].join('\n');

    const blocks = report.checks.length ? report.checks.map(checkBlock).join('\n\n') : 'Nothing to report at this severity.';

    const embed = new EmbedBuilder()
      .setColor(tone.color)
      .setTitle(`Server audit — ${report.guildName}`)
      .setDescription(`${header}\n\n${truncate(blocks, 3800)}`)
      .setFooter({ text: 'Read-only audit · nothing was changed' })
      .setTimestamp();

    return interaction.editReply({ embeds: [embed] });
  },
};
