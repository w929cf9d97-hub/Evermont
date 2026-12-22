const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } = require('discord.js');
const { branded } = require('../utils/embeds');
const { isAdministrator } = require('../utils/permissions');
const { randomUUID } = require('node:crypto');
const { historyQueries } = require('../services/history-state');

const commands = [
  new SlashCommandBuilder().setName('moderation-history').setDescription('View staff-only moderation records')
    .addUserOption((o) => o.setName('user').setDescription('Target user'))
    .addStringOption((o) => o.setName('case_id').setDescription('Exact case ID'))
    .addStringOption((o) => o.setName('action').setDescription('Filter by action').addChoices(
      ...['ban','unban','timeout','untimeout','kick','voice_disconnect'].map((v) => ({ name: v, value: v }))
    ))
    .addStringOption((o) => o.setName('scope').setDescription('History scope').addChoices({ name: 'This server', value: 'server' }, { name: 'Global network', value: 'global' })),
  new SlashCommandBuilder().setName('lookup').setDescription('Staff lookup of global and server moderation status')
    .addUserOption((o) => o.setName('user').setDescription('User to look up').setRequired(true))
];

function historyEmbed(rows, page, total) {
  const body = rows.length ? rows.map((r) =>
    `**${r.action.toUpperCase()}** · \`${r.case_id}\` · <@${r.target_id}>\n` +
    `Moderator: <@${r.moderator_id}> · Status: **${r.status}** · <t:${Math.floor(new Date(r.created_at).getTime() / 1000)}:R>\n` +
    `Reason: ${r.reason.slice(0, 350)}`
  ).join('\n\n') : 'No matching moderation records.';
  return branded(`LIFE POINT | Moderation history · ${page + 1}`, `${body}\n\nPage ${page + 1} of ${Math.max(1, Math.ceil(total / 5))}`);
}

async function fetchPage(db, guildId, userId, caseId, action, scope, page) {
  const params = [];
  const where = [];
  if (scope !== 'global') { params.push(guildId); where.push(`c.guild_id=$${params.length}`); }
  else where.push("c.scope='global'");
  if (userId) { params.push(userId); where.push(`c.target_id=$${params.length}`); }
  if (caseId) { params.push(caseId); where.push(`c.case_id=$${params.length}`); }
  if (action) { params.push(action); where.push(`c.action=$${params.length}`); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const count = await db.query(`SELECT COUNT(*)::int AS total FROM moderation_cases c ${clause}`, params);
  const rows = await db.query(
    `SELECT c.* FROM moderation_cases c ${clause} ORDER BY c.created_at DESC LIMIT 5 OFFSET $${params.length + 1}`,
    [...params, page * 5]
  );
  return { rows: rows.rows, total: count.rows[0].total };
}

async function execute(interaction, { db }) {
  if (!interaction.guild) return interaction.reply({ content: 'This command must be used in a server.', ephemeral: true });
  const userId = interaction.options.getUser('user')?.id || null;
  const authorized = isAdministrator(interaction.member) ||
    interaction.memberPermissions.has(PermissionFlagsBits.ModerateMembers) ||
    interaction.memberPermissions.has(PermissionFlagsBits.BanMembers);
  if (!authorized) return interaction.reply({ content: 'Moderation history is restricted to server staff.', ephemeral: true });
  if (interaction.commandName === 'moderation-history' &&
      interaction.options.getString('scope') === 'global' && !isAdministrator(interaction.member)) {
    return interaction.reply({ content: 'Global network history is restricted to server administrators.', ephemeral: true });
  }
  await interaction.deferReply({ ephemeral: true });
  if (interaction.commandName === 'lookup') {
    const target = interaction.options.getUser('user');
    const global = await db.query('SELECT COUNT(*)::int AS count FROM global_moderation_records WHERE target_id=$1', [target.id]);
    const local = await db.query('SELECT COUNT(*)::int AS count FROM moderation_cases WHERE guild_id=$1 AND target_id=$2', [interaction.guild.id, target.id]);
    const active = await db.query(
      "SELECT case_id,action,scope FROM moderation_cases WHERE target_id=$1 AND status='active' AND (guild_id=$2 OR scope='global') ORDER BY created_at DESC LIMIT 10",
      [target.id, interaction.guild.id]
    );
    return interaction.editReply({
      embeds: [branded(`LIFE POINT | Staff lookup · ${target.username}`,
        `User: <@${target.id}> (\`${target.id}\`)\nGlobal moderation records: **${global.rows[0].count}**\nThis-server records: **${local.rows[0].count}**\nActive records: ${active.rows.length ? active.rows.map((r) => `\`${r.case_id}\` ${r.action} (${r.scope})`).join(', ') : '**None**'}`)],
    });
  }
  const scope = interaction.options.getString('scope') || 'server';
  const caseId = interaction.options.getString('case_id')?.trim().toUpperCase() || null;
  const action = interaction.options.getString('action');
  const data = await fetchPage(db, interaction.guild.id, userId, caseId, action, scope, 0);
  const owner = interaction.user.id;
  const key = randomUUID().slice(0, 8);
  historyQueries.set(key, { guildId: interaction.guild.id, userId, caseId, action, scope, owner, expires: Date.now() + 30 * 60 * 1000 });
  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`hist:prev:${owner}:0:${key}`).setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId(`hist:next:${owner}:0:${key}`).setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(data.total <= 5)
  );
  return interaction.editReply({ embeds: [historyEmbed(data.rows, 0, data.total)], components: [buttons] });
}

module.exports = { commands, execute, fetchPage, historyEmbed };
