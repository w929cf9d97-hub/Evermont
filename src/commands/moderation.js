const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { branded, COLORS } = require('../utils/embeds');
const { hasHighCommandRole, hierarchyCheck } = require('../utils/permissions');
const { consume } = require('../utils/limiter');
const { createCase, enforceGlobalBan, notifyCase } = require('../services/moderation');

const commands = [
  new SlashCommandBuilder().setName('ban').setDescription('Ban a member, locally or across registered network servers')
    .addUserOption((o) => o.setName('user').setDescription('Member to ban').setRequired(true))
    .addStringOption((o) => o.setName('scope').setDescription('Enforcement scope').addChoices({ name: 'This server', value: 'server' }, { name: 'Global network', value: 'global' }).setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason').setMaxLength(500))
    .addBooleanOption((o) => o.setName('confirm_global').setDescription('Confirm a network-wide ban')),
  new SlashCommandBuilder().setName('unban').setDescription('Unban a user from this server')
    .addStringOption((o) => o.setName('user_id').setDescription('Discord user ID').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason').setMaxLength(500)),
  new SlashCommandBuilder().setName('timeout').setDescription('Timeout a member')
    .addUserOption((o) => o.setName('user').setDescription('Member to timeout').setRequired(true))
    .addIntegerOption((o) => o.setName('minutes').setDescription('Timeout duration, 1 to 40320 minutes').setMinValue(1).setMaxValue(40320).setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason').setMaxLength(500)),
  new SlashCommandBuilder().setName('untimeout').setDescription('Remove a member timeout')
    .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason').setMaxLength(500)),
  new SlashCommandBuilder().setName('kick').setDescription('Kick a member')
    .addUserOption((o) => o.setName('user').setDescription('Member to kick').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason').setMaxLength(500)),
  new SlashCommandBuilder().setName('disconnect').setDescription('Disconnect a member from voice or kick them')
    .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
    .addStringOption((o) => o.setName('action').setDescription('Action to perform').addChoices({ name: 'Disconnect from voice', value: 'voice' }, { name: 'Kick from server', value: 'kick' }).setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason').setMaxLength(500))
];

const permissions = {
  ban: [PermissionFlagsBits.BanMembers, 'ban'],
  unban: [PermissionFlagsBits.BanMembers, 'ban'],
  timeout: [PermissionFlagsBits.ModerateMembers, 'timeout'],
  untimeout: [PermissionFlagsBits.ModerateMembers, 'timeout'],
  kick: [PermissionFlagsBits.KickMembers, 'kick'],
  disconnect: [PermissionFlagsBits.MoveMembers, 'disconnect']
};

async function execute(interaction, { db, client }) {
  if (!interaction.guild) return interaction.reply({ content: 'This command must be used in a server.', ephemeral: true });
  await interaction.deferReply({ ephemeral: true });
  const guild = interaction.guild;
  const actionName = interaction.commandName === 'disconnect' && interaction.options.getString('action') === 'kick'
    ? 'kick' : interaction.commandName;
  const [permission, highCommand] = permissions[actionName];
  const roleRows = (await db.query('SELECT role_id, command FROM high_command_roles WHERE guild_id=$1', [guild.id])).rows;
  const staffRanks = (await db.query(
    `SELECT r.role_id,p.command FROM staff_ranks r JOIN staff_permissions p ON p.staff_rank_id=r.id
     WHERE r.guild_id=$1 AND r.role_id IS NOT NULL`,
    [guild.id]
  )).rows;
  const configuredRankPolicy = staffRanks.length > 0;
  const hasRankAccess = staffRanks.some((rank) => interaction.member.roles.cache.has(rank.role_id) && rank.command === actionName);
  const hasDiscordPermission = permission && interaction.memberPermissions.has(permission);
  const isAuthorized = hasHighCommandRole(interaction.member, highCommand, roleRows) ||
    (hasDiscordPermission && (!configuredRankPolicy || hasRankAccess));
  const enabled = await db.query('SELECT commands_enabled FROM server_config WHERE guild_id=$1', [guild.id]);
  if (enabled.rows[0]?.commands_enabled[actionName] === false) {
    return interaction.editReply({ content: `/${actionName} is disabled by this server’s LIFE POINT configuration.` });
  }
  if (!isAuthorized) {
    return interaction.editReply({ content: 'You need the required Discord permission or an authorized LIFE POINT high-command role.' });
  }
  if (!consume(`${guild.id}:${interaction.user.id}:mod`, 5, 60000)) {
    return interaction.editReply({ content: 'Moderation rate limit reached. Please wait before trying again.' });
  }
  const reason = interaction.options.getString('reason') || 'No reason provided';
  const targetUser = interaction.options.getUser('user');
  const global = interaction.commandName === 'ban' && interaction.options.getString('scope') === 'global';
  if (global && !interaction.options.getBoolean('confirm_global')) {
    return interaction.editReply({ content: 'Global ban not confirmed. Set `confirm_global` to true only after reviewing network-wide impact.' });
  }
  if (global) {
    const source = await db.query('SELECT registered, global_bans_enabled FROM servers WHERE guild_id=$1', [guild.id]);
    if (!source.rows[0]?.registered || !source.rows[0]?.global_bans_enabled) {
      return interaction.editReply({ content: 'This server is not registered with global bans enabled. An administrator must configure `/global-settings` first.' });
    }
    const duplicate = await db.query(
      "SELECT case_id FROM moderation_cases WHERE target_id=$1 AND scope='global' AND action='ban' AND status='active' LIMIT 1",
      [targetUser.id]
    );
    if (duplicate.rowCount) return interaction.editReply({ content: `An active global ban already exists as case \`${duplicate.rows[0].case_id}\`.` });
  }

  let targetMember = null;
  if (targetUser) {
    try { targetMember = await guild.members.fetch(targetUser.id); } catch {}
  }
  const action = actionName === 'disconnect'
    ? (interaction.options.getString('action') === 'voice' ? 'voice_disconnect' : 'kick')
    : interaction.commandName;
  const failedPreflight = async (message, targetId = targetUser?.id) => {
    const attempt = await createCase({
      db, guildId: guild.id, targetId: targetId || interaction.options.getString('user_id'),
      moderatorId: interaction.user.id, action, reason, scope: global ? 'global' : 'server',
      interactionId: interaction.id
    });
    await attempt.finish('failed');
    await notifyCase(client, db, guild, attempt, 'failed', message);
    return interaction.editReply({
      embeds: [branded('LIFE POINT | Action blocked', `${message}\nFailed attempt recorded as \`${attempt.caseId}\`.`, COLORS.error)]
    });
  };
  if (['timeout', 'untimeout', 'kick', 'voice_disconnect'].includes(action) && !targetMember) {
    return failedPreflight('The target must be a current server member for this action.');
  }
  if (targetMember) {
    const hierarchyError = hierarchyCheck(guild, interaction.member, targetMember);
    if (hierarchyError) return failedPreflight(hierarchyError);
  }

  if (action === 'unban') {
    const id = interaction.options.getString('user_id');
    if (!/^\d{17,20}$/.test(id)) return interaction.editReply({ content: 'Enter a valid Discord user ID.' });
    if (!guild.members.me?.permissions.has(PermissionFlagsBits.BanMembers)) {
      return failedPreflight('The bot needs Ban Members permission.', id);
    }
    const result = await createCase({ db, guildId: guild.id, targetId: id, moderatorId: interaction.user.id, action, reason, interactionId: interaction.id });
    let failure;
    try {
      await guild.members.unban(id, reason);
      await db.query("UPDATE moderation_cases SET status='reversed' WHERE guild_id=$1 AND target_id=$2 AND action='ban' AND status='active'", [guild.id, id]);
    } catch (error) { failure = error; }
    await result.finish(failure ? 'failed' : 'completed');
    await notifyCase(client, db, guild, result, failure ? 'failed' : 'success', failure?.message);
    return interaction.editReply({
      embeds: [branded(failure ? 'LIFE POINT | Unban failed' : 'LIFE POINT | Unbanned',
        failure ? `Discord rejected the unban: ${failure.message}\nCase: \`${result.caseId}\`` : `User \`${id}\` unbanned.\nCase: \`${result.caseId}\``,
        failure ? COLORS.error : COLORS.success)]
    });
  }

  const requiredBotPermission = action === 'ban' ? PermissionFlagsBits.BanMembers :
    action === 'kick' ? PermissionFlagsBits.KickMembers :
    ['timeout', 'untimeout'].includes(action) ? PermissionFlagsBits.ModerateMembers : null;
  if (requiredBotPermission && !guild.members.me.permissions.has(requiredBotPermission)) {
    return failedPreflight('The bot does not have the required Discord permission.');
  }
  if (action === 'voice_disconnect' && (!targetMember?.voice.channel || !guild.members.me.permissions.has(PermissionFlagsBits.MoveMembers))) {
    return failedPreflight(targetMember?.voice.channel ? 'The bot needs Move Members permission.' : 'The target is not connected to voice.');
  }
  const result = await createCase({
    db, guildId: guild.id, targetId: targetUser.id, moderatorId: interaction.user.id,
    action, reason, scope: global ? 'global' : 'server', interactionId: interaction.id
  });
  if (global) {
    const enforcement = await enforceGlobalBan({ db, client, guild, targetId: targetUser.id, reason, result });
    const successful = enforcement.filter((item) => item.status === 'success').length;
    await result.finish(successful ? 'active' : 'failed', enforcement);
    const summary = enforcement.length
      ? enforcement.map((item) => `${item.guildName}: ${item.status}${item.details ? ` (${item.details})` : ''}`).join('\n')
      : 'No participating guilds were available for enforcement.';
    return interaction.editReply({ embeds: [branded(
      successful ? 'LIFE POINT | Global ban enforcement' : 'LIFE POINT | Global ban not enforced',
      `Case: \`${result.caseId}\`\nSuccessful bans: **${successful}/${enforcement.length}**\n${summary}`,
      successful ? COLORS.success : COLORS.error
    )] });
  }
  let failure;
  try {
    if (action === 'ban') await guild.members.ban(targetUser.id, { reason });
    else if (action === 'kick') await targetMember.kick(reason);
    else if (action === 'timeout') await targetMember.timeout(interaction.options.getInteger('minutes') * 60000, reason);
    else if (action === 'untimeout') await targetMember.timeout(null, reason);
    else if (action === 'voice_disconnect') await targetMember.voice.disconnect(reason);
    if (action === 'untimeout') {
      await db.query("UPDATE moderation_cases SET status='reversed' WHERE guild_id=$1 AND target_id=$2 AND action='timeout' AND status='active'", [guild.id, targetUser.id]);
    }
  } catch (error) { failure = error; }
  await result.finish(failure ? 'failed' : ['ban', 'timeout'].includes(action) ? 'active' : 'completed');
  await notifyCase(client, db, guild, result, failure ? 'failed' : 'success', failure?.message);
  return interaction.editReply({
    embeds: [branded(failure ? 'LIFE POINT | Moderation failed' : 'LIFE POINT | Moderation action complete',
      failure ? `${failure.message}\nCase: \`${result.caseId}\`` : `Action: **${action}**\nTarget: <@${targetUser.id}>\nReason: ${reason}\nCase: \`${result.caseId}\``,
      failure ? COLORS.error : COLORS.success)]
  });
}

module.exports = { commands, execute };
