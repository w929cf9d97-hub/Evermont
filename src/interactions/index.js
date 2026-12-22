const { randomUUID } = require('node:crypto');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, RoleSelectMenuBuilder,
  StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle
} = require('discord.js');
const { query } = require('../database/pool');
const { branded, COLORS } = require('../utils/embeds');
const { canConfigure, isAdministrator } = require('../utils/permissions');
const { audit } = require('../services/audit');
const { consume } = require('../utils/limiter');
const { fetchPage, historyEmbed } = require('../commands/history');
const { historyQueries } = require('../services/history-state');

const pendingRoleSelections = new Map();
const knownCommands = ['ban', 'timeout', 'disconnect', 'kick'];
const rankCommands = ['ban', 'unban', 'timeout', 'untimeout', 'kick', 'disconnect'];

function ownId(customId) {
  const parts = customId.split(':');
  if (parts[0] === 'hc' && parts[1] === 'access') return parts[2];
  if (parts[0] === 'rank' && ['role', 'which'].includes(parts[1])) return parts[2];
  return parts.at(-1);
}

function ownerAllowed(interaction) {
  return interaction.user.id === ownId(interaction.customId);
}

async function admin(interaction) {
  if (!interaction.inGuild() || !canConfigure(interaction.member)) {
    await interaction.reply({ content: 'Only server administrators can use this configuration control.', ephemeral: true });
    return false;
  }
  if (!ownerAllowed(interaction)) {
    await interaction.reply({ content: 'This control belongs to another administrator. Reopen the configuration command to use it.', ephemeral: true });
    return false;
  }
  return true;
}

async function authorizedHistory(interaction) {
  if (!interaction.inGuild() || !(isAdministrator(interaction.member) ||
    interaction.memberPermissions.has('ModerateMembers') || interaction.memberPermissions.has('BanMembers'))) {
    await interaction.reply({ content: 'Moderation history is restricted to server staff.', ephemeral: true });
    return false;
  }
  return true;
}

function modalText(id, label, style = TextInputStyle.Short, required = true, maxLength = 100) {
  return new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(maxLength)
  );
}

async function executeComponent(interaction, { db }) {
  const [namespace, action] = interaction.customId.split(':');
  if (namespace === 'hc') {
    if (!await admin(interaction)) return;
    if (action === 'next') {
      const menu = new RoleSelectMenuBuilder().setCustomId(`hc:roles:${interaction.user.id}`)
        .setPlaceholder('Select roles to configure').setMinValues(0).setMaxValues(25);
      return interaction.update({
        content: 'Select staff roles. You will configure the commands for each selected role next.',
        components: [new ActionRowBuilder().addComponents(menu)]
      });
    }
    if (action === 'roles') {
      if (interaction.values.includes(interaction.guildId)) {
        return interaction.update({ content: 'The @everyone role cannot receive high command permissions.', components: [] });
      }
      pendingRoleSelections.set(`${interaction.guildId}:${interaction.user.id}`, {
        roles: [...interaction.values],
        expires: Date.now() + 10 * 60 * 1000
      });
      if (!interaction.values.length) {
        return interaction.update({ content: 'No roles selected. Existing role permissions were not changed.', components: [] });
      }
      const opts = interaction.values.slice(0, 25).map((id) => ({
        label: interaction.guild.roles.cache.get(id)?.name?.slice(0, 100) || id,
        value: id
      }));
      return interaction.update({
        content: 'Choose one of the selected roles to edit its command access.',
        components: [new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder().setCustomId(`hc:role:${interaction.user.id}`).setPlaceholder('Select a role')
            .setMinValues(1).setMaxValues(1).addOptions(opts)
        )]
      });
    }
    if (action === 'role') {
      const pending = pendingRoleSelections.get(`${interaction.guildId}:${interaction.user.id}`);
      if (!pending || pending.expires < Date.now() || !pending.roles.includes(interaction.values[0])) {
        return interaction.reply({ content: 'Role selection expired or invalid. Reopen `/high-commands-ranks`.', ephemeral: true });
      }
      const roleId = interaction.values[0];
      await interaction.deferUpdate();
      const saved = await db.query('SELECT command FROM high_command_roles WHERE guild_id=$1 AND role_id=$2', [interaction.guildId, roleId]);
      const choices = knownCommands.map((command) => ({
        label: command[0].toUpperCase() + command.slice(1),
        value: command,
        default: saved.rows.some((row) => row.command === command)
      }));
      return interaction.editReply({
        content: `Choose the commands **${interaction.guild.roles.cache.get(roleId)?.name || 'selected role'}** may use. Unselected commands are removed.`,
        components: [new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder().setCustomId(`hc:access:${interaction.user.id}:${roleId}`)
            .setPlaceholder('Choose command permissions').setMinValues(0).setMaxValues(knownCommands.length).addOptions(choices)
        )]
      });
    }
    if (action === 'access') {
      const roleId = interaction.customId.split(':')[3];
      const pending = pendingRoleSelections.get(`${interaction.guildId}:${interaction.user.id}`);
      if (!pending || pending.expires < Date.now() || !pending.roles.includes(roleId)) {
        return interaction.reply({ content: 'Role selection expired or invalid. Reopen `/high-commands-ranks`.', ephemeral: true });
      }
      await interaction.deferUpdate();
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM high_command_roles WHERE guild_id=$1 AND role_id=$2', [interaction.guildId, roleId]);
        for (const command of interaction.values) {
          if (!knownCommands.includes(command)) throw new Error('Invalid high command value');
          await client.query(
            'INSERT INTO high_command_roles(guild_id,role_id,command,updated_by) VALUES($1,$2,$3,$4)',
            [interaction.guildId, roleId, command, interaction.user.id]
          );
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      await audit(interaction.guildId, interaction.user.id, 'high_command_roles_updated', { roleId, commands: interaction.values });
      return interaction.editReply({
        content: `Saved permissions for <@&${roleId}>: ${interaction.values.length ? interaction.values.join(', ') : 'none (all permissions removed)'}. Choose another selected role or finish.`,
        components: [
          new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder().setCustomId(`hc:role:${interaction.user.id}`).setPlaceholder('Configure another selected role')
              .setMinValues(1).setMaxValues(1).addOptions(pending.roles.slice(0, 25).map((id) => ({
                label: interaction.guild.roles.cache.get(id)?.name?.slice(0, 100) || id,
                value: id
              })))
          ),
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`hc:finish:${interaction.user.id}`).setLabel('Finish').setStyle(ButtonStyle.Secondary)
          )
        ]
      });
    }
    if (action === 'finish') {
      pendingRoleSelections.delete(`${interaction.guildId}:${interaction.user.id}`);
      return interaction.update({ content: 'High command role permissions saved.', components: [] });
    }
  }

  if (namespace === 'setting') {
    if (!await admin(interaction)) return;
    const field = interaction.customId.split(':')[1];
    const fields = { notifications: 'notifications_enabled', case_logging: 'case_logging_enabled', appeals: 'appeals_enabled' };
    const column = fields[field];
    if (!column) return interaction.reply({ content: 'Unknown setting.', ephemeral: true });
    await interaction.deferUpdate();
    const result = await db.query(
      `UPDATE server_config SET ${column}=NOT ${column},updated_at=NOW() WHERE guild_id=$1 RETURNING ${column}`,
      [interaction.guildId]
    );
    await audit(interaction.guildId, interaction.user.id, 'server_setting_toggled', { field, value: result.rows[0][column] });
    return interaction.editReply({
      content: `${field.replace('_', ' ')} ${result.rows[0][column] ? 'enabled' : 'disabled'}. Reopen configuration to change another setting.`,
      embeds: [], components: []
    });
  }

  if (namespace === 'logs') {
    if (!await admin(interaction)) return;
    await interaction.deferUpdate();
    if (action === 'channel') {
      const channelId = interaction.values[0];
      await db.query('UPDATE server_config SET log_channel_id=$2,updated_at=NOW() WHERE guild_id=$1', [interaction.guildId, channelId]);
      await audit(interaction.guildId, interaction.user.id, 'moderation_log_channel_changed', { channelId });
      return interaction.editReply({ content: `Moderation logs will be sent to <#${channelId}>.`, embeds: [], components: [] });
    }
    if (action === 'clear') {
      await db.query('UPDATE server_config SET log_channel_id=NULL,updated_at=NOW() WHERE guild_id=$1', [interaction.guildId]);
      await audit(interaction.guildId, interaction.user.id, 'moderation_log_channel_cleared');
      return interaction.editReply({ content: 'Moderation log channel cleared.', embeds: [], components: [] });
    }
  }

  if (namespace === 'commands') {
    if (!await admin(interaction)) return;
    await interaction.deferUpdate();
    const enabled = Object.fromEntries(rankCommands.map((command) => [command, interaction.values.includes(command)]));
    await db.query('UPDATE server_config SET commands_enabled=$2::jsonb,updated_at=NOW() WHERE guild_id=$1', [interaction.guildId, JSON.stringify(enabled)]);
    await audit(interaction.guildId, interaction.user.id, 'command_settings_changed', enabled);
    return interaction.editReply({ content: `Enabled commands saved: ${interaction.values.map((v) => `/${v}`).join(', ') || 'none'}.`, embeds: [], components: [] });
  }

  if (namespace === 'global') {
    if (!await admin(interaction)) return;
    await interaction.deferUpdate();
    if (action === 'register') {
      const state = await db.query(
        `UPDATE servers SET registered=NOT registered,
         global_bans_enabled=CASE WHEN registered THEN FALSE ELSE TRUE END,
         updated_at=NOW() WHERE guild_id=$1 RETURNING registered,global_bans_enabled`,
        [interaction.guildId]
      );
      await audit(interaction.guildId, interaction.user.id, 'network_registration_changed', {
        registered: state.rows[0].registered,
        globalBansEnabled: state.rows[0].global_bans_enabled
      });
      return interaction.editReply({
        content: state.rows[0].registered
          ? 'This server is now registered with the default global ban policy enabled. Disable participation below if needed.'
          : 'This server was unregistered and global enforcement disabled.',
        embeds: [], components: []
      });
    }
    if (action === 'enabled') {
      const state = await db.query(
        `UPDATE servers SET global_bans_enabled=NOT global_bans_enabled,updated_at=NOW()
         WHERE guild_id=$1 AND registered=TRUE RETURNING global_bans_enabled`,
        [interaction.guildId]
      );
      if (!state.rowCount) return interaction.editReply({ content: 'Register this server before enabling global bans.', embeds: [], components: [] });
      await audit(interaction.guildId, interaction.user.id, 'global_ban_policy_changed', { enabled: state.rows[0].global_bans_enabled });
      return interaction.editReply({
        content: `Global ban participation ${state.rows[0].global_bans_enabled ? 'enabled' : 'disabled'}. Reopen configuration to change it again.`,
        embeds: [], components: []
      });
    }
  }

  if (namespace === 'rank') {
    if (!await admin(interaction)) return;
    if (action === 'create' || action === 'rename' || action === 'remove' || action === 'permissions') {
      const modal = new ModalBuilder().setCustomId(`rankmodal:${action}:${interaction.user.id}`)
        .setTitle(`LIFE POINT | ${action} rank`);
      if (action === 'create') {
        modal.addComponents(
          modalText('name', 'Rank name', TextInputStyle.Short, true, 50),
          modalText('commands', 'Command access (comma-separated)', TextInputStyle.Short, false, 200)
        );
      } else if (action === 'rename') {
        modal.addComponents(modalText('old_name', 'Current rank name'), modalText('name', 'New rank name'));
      } else if (action === 'permissions') {
        modal.addComponents(
          modalText('name', 'Rank name'),
          modalText('commands', 'Command access (comma-separated)', TextInputStyle.Short, false, 200)
        );
      } else {
        modal.addComponents(modalText('name', 'Rank name to remove'));
      }
      return interaction.showModal(modal);
    }
    if (action === 'assign') {
      return interaction.update({
        content: 'Select a role to assign to an existing staff rank.',
        components: [new ActionRowBuilder().addComponents(
          new RoleSelectMenuBuilder().setCustomId(`rank:role:${interaction.user.id}`).setMinValues(1).setMaxValues(1)
        )]
      });
    }
    if (action === 'role') {
      if (interaction.values[0] === interaction.guildId) {
        return interaction.update({ content: 'The @everyone role cannot be assigned to a staff rank.', components: [] });
      }
      await interaction.deferUpdate();
      const roles = await db.query('SELECT name FROM staff_ranks WHERE guild_id=$1 ORDER BY id', [interaction.guildId]);
      if (!roles.rowCount) return interaction.editReply({ content: 'Create a rank before assigning a role.', components: [] });
      pendingRoleSelections.set(`rank:${interaction.guildId}:${interaction.user.id}`, {
        roleId: interaction.values[0], expires: Date.now() + 10 * 60 * 1000
      });
      return interaction.editReply({
        content: `Choose the rank for <@&${interaction.values[0]}>.`,
        components: [new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder().setCustomId(`rank:which:${interaction.user.id}`).setMinValues(1).setMaxValues(1)
            .addOptions(roles.rows.map((r) => ({ label: r.name, value: r.name })))
        )]
      });
    }
    if (action === 'which') {
      const pending = pendingRoleSelections.get(`rank:${interaction.guildId}:${interaction.user.id}`);
      if (!pending || pending.expires < Date.now()) return interaction.reply({ content: 'Role selection expired. Reopen `/staff-ranks`.', ephemeral: true });
      await interaction.deferUpdate();
      await db.query('UPDATE staff_ranks SET role_id=$3 WHERE guild_id=$1 AND name=$2', [interaction.guildId, interaction.values[0], pending.roleId]);
      pendingRoleSelections.delete(`rank:${interaction.guildId}:${interaction.user.id}`);
      await audit(interaction.guildId, interaction.user.id, 'staff_rank_role_assigned', { rank: interaction.values[0], roleId: pending.roleId });
      return interaction.editReply({ content: `Role <@&${pending.roleId}> assigned to **${interaction.values[0]}**.`, components: [] });
    }
  }

  if (namespace === 'hist') {
    if (!await authorizedHistory(interaction)) return;
    const [, direction, owner, pageString, key] = interaction.customId.split(':');
    if (interaction.user.id !== owner) return interaction.reply({ content: 'This history view belongs to another moderator.', ephemeral: true });
    const state = historyQueries.get(key);
    if (!state || state.expires < Date.now() || state.guildId !== interaction.guildId || state.owner !== owner) {
      historyQueries.delete(key);
      return interaction.reply({ content: 'This history view expired. Run `/moderation-history` again.', ephemeral: true });
    }
    await interaction.deferUpdate();
    const page = Math.max(0, Number(pageString) + (direction === 'next' ? 1 : -1));
    const data = await fetchPage(db, state.guildId, state.userId, state.caseId, state.action, state.scope, page);
    const maxPage = Math.max(0, Math.ceil(data.total / 5) - 1);
    const actualPage = Math.min(page, maxPage);
    const actualData = actualPage === page ? data : await fetchPage(db, state.guildId, state.userId, state.caseId, state.action, state.scope, actualPage);
    return interaction.editReply({
      embeds: [historyEmbed(actualData.rows, actualPage, actualData.total)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`hist:prev:${owner}:${actualPage}:${key}`).setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(actualPage === 0),
        new ButtonBuilder().setCustomId(`hist:next:${owner}:${actualPage}:${key}`).setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled((actualPage + 1) * 5 >= actualData.total)
      )]
    });
  }
}

async function executeModal(interaction, { db }) {
  const [namespace, action] = interaction.customId.split(':');
  if (namespace === 'appeal') {
    if (!interaction.inGuild()) return interaction.reply({ content: 'Appeals must be submitted in the server where the case was issued.', ephemeral: true });
    if (!consume(`${interaction.guildId}:${interaction.user.id}:appeal-submit`, 3, 60000)) {
      return interaction.reply({ content: 'Appeal rate limit reached. Please wait before submitting again.', ephemeral: true });
    }
    await interaction.deferReply({ ephemeral: true });
    const config = await db.query('SELECT appeals_enabled FROM server_config WHERE guild_id=$1', [interaction.guildId]);
    if (config.rows[0]?.appeals_enabled === false) return interaction.editReply({ content: 'Appeals are currently disabled in this server.' });
    const caseId = interaction.fields.getTextInputValue('case_id').trim().toUpperCase();
    const explanation = interaction.fields.getTextInputValue('explanation').trim();
    if (explanation.length < 20) return interaction.editReply({ content: 'Please provide at least 20 characters explaining your appeal.' });
    const record = await db.query(
      'SELECT case_id,target_id FROM moderation_cases WHERE case_id=$1 AND guild_id=$2',
      [caseId, interaction.guildId]
    );
    if (!record.rowCount || record.rows[0].target_id !== interaction.user.id) {
      return interaction.editReply({ content: 'That case was not found in this server, or you are not the person recorded as its target.' });
    }
    const pending = await db.query(
      "SELECT 1 FROM moderation_appeals WHERE case_id=$1 AND applicant_id=$2 AND status='pending'",
      [caseId, interaction.user.id]
    );
    if (pending.rowCount) return interaction.editReply({ content: 'You already have a pending appeal for this case.' });
    const appealId = `AP-${randomUUID().slice(0, 8).toUpperCase()}`;
    await db.query(
      'INSERT INTO moderation_appeals(appeal_id,case_id,guild_id,applicant_id,explanation) VALUES($1,$2,$3,$4,$5)',
      [appealId, caseId, interaction.guildId, interaction.user.id, explanation]
    );
    await audit(interaction.guildId, interaction.user.id, 'appeal_submitted', { appealId, caseId });
    return interaction.editReply({ embeds: [branded('LIFE POINT | Appeal submitted', `Your appeal is recorded as \`${appealId}\`. Staff will review it.`)] });
  }
  if (namespace === 'rankmodal') {
    if (!interaction.inGuild() || !canConfigure(interaction.member) || interaction.user.id !== interaction.customId.split(':')[2]) {
      return interaction.reply({ content: 'Only the administrator who opened this form may submit it.', ephemeral: true });
    }
    await interaction.deferReply({ ephemeral: true });
    const guildId = interaction.guildId;
    const name = interaction.fields.getTextInputValue('name').trim();
    if (action === 'create') {
      if (!/^[\p{L}\p{N} _-]{2,50}$/u.test(name)) return interaction.editReply({ content: 'Rank names must be 2–50 letters, numbers, spaces, underscores, or hyphens.' });
      const commands = interaction.fields.getTextInputValue('commands').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean);
      if (commands.some((command) => !rankCommands.includes(command))) return interaction.editReply({ content: `Allowed command names: ${rankCommands.join(', ')}.` });
      const client = await db.connect();
      let rank;
      try {
        await client.query('BEGIN');
        rank = (await client.query(
          'INSERT INTO staff_ranks(guild_id,name,command_access) VALUES($1,$2,$3) RETURNING id',
          [guildId, name, commands]
        )).rows[0];
        for (const command of commands) {
          await client.query(
            'INSERT INTO staff_permissions(guild_id,staff_rank_id,command,granted_by) VALUES($1,$2,$3,$4)',
            [guildId, rank.id, command, interaction.user.id]
          );
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      await audit(guildId, interaction.user.id, 'staff_rank_created', { name, commands });
      return interaction.editReply({ content: `Created rank **${name}**.` });
    }
    if (action === 'permissions') {
      const commands = interaction.fields.getTextInputValue('commands').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean);
      if (commands.some((command) => !rankCommands.includes(command))) return interaction.editReply({ content: `Allowed command names: ${rankCommands.join(', ')}.` });
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const rank = await client.query('UPDATE staff_ranks SET command_access=$3 WHERE guild_id=$1 AND name=$2 RETURNING id', [guildId, name, commands]);
        if (!rank.rowCount) {
          await client.query('ROLLBACK');
          return interaction.editReply({ content: 'Rank not found.' });
        }
        await client.query('DELETE FROM staff_permissions WHERE staff_rank_id=$1', [rank.rows[0].id]);
        for (const command of commands) {
          await client.query(
            'INSERT INTO staff_permissions(guild_id,staff_rank_id,command,granted_by) VALUES($1,$2,$3,$4)',
            [guildId, rank.rows[0].id, command, interaction.user.id]
          );
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      await audit(guildId, interaction.user.id, 'staff_rank_permissions_changed', { name, commands });
      return interaction.editReply({ content: `Updated command access for **${name}**: ${commands.join(', ') || 'none'}.` });
    }
    if (action === 'rename') {
      const oldName = interaction.fields.getTextInputValue('old_name').trim();
      if (!/^[\p{L}\p{N} _-]{2,50}$/u.test(name)) return interaction.editReply({ content: 'Rank names must be 2–50 letters, numbers, spaces, underscores, or hyphens.' });
      const update = await db.query('UPDATE staff_ranks SET name=$3 WHERE guild_id=$1 AND name=$2', [guildId, oldName, name]);
      if (!update.rowCount) return interaction.editReply({ content: 'Rank not found.' });
      await audit(guildId, interaction.user.id, 'staff_rank_renamed', { oldName, name });
      return interaction.editReply({ content: `Renamed **${oldName}** to **${name}**.` });
    }
    if (action === 'remove') {
      const remove = await db.query('DELETE FROM staff_ranks WHERE guild_id=$1 AND name=$2', [guildId, name]);
      if (!remove.rowCount) return interaction.editReply({ content: 'Rank not found.' });
      await audit(guildId, interaction.user.id, 'staff_rank_removed', { name });
      return interaction.editReply({ content: `Removed **${name}**.` });
    }
  }
}

module.exports = { executeComponent, executeModal, historyQueries };
