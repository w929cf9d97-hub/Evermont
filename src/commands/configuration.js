const { SlashCommandBuilder } = require('discord.js');
const { branded } = require('../utils/embeds');
const { canConfigure } = require('../utils/permissions');

const commands = [
  new SlashCommandBuilder().setName('high-commands-ranks').setDescription('Configure high command role access'),
  new SlashCommandBuilder().setName('mod-settings').setDescription('Configure moderation notifications and case logging'),
  new SlashCommandBuilder().setName('mod-logs').setDescription('Set or clear this server’s moderation log channel'),
  new SlashCommandBuilder().setName('staff-ranks').setDescription('Manage staff ranks and linked roles'),
  new SlashCommandBuilder().setName('command-settings').setDescription('Enable or disable LIFE POINT moderation commands'),
  new SlashCommandBuilder().setName('global-settings').setDescription('Register this server and configure global ban participation')
];

async function execute(interaction, { db }) {
  if (!interaction.guild) return interaction.reply({ content: 'Use this configuration in a server.', ephemeral: true });
  if (!canConfigure(interaction.member)) return interaction.reply({ content: 'Only server administrators can change LIFE POINT configuration.', ephemeral: true });
  await interaction.deferReply({ ephemeral: true });
  const guildId = interaction.guild.id;
  await db.query(
    `INSERT INTO servers(guild_id,name) VALUES($1,$2) ON CONFLICT(guild_id) DO UPDATE SET name=EXCLUDED.name,updated_at=NOW()`,
    [guildId, interaction.guild.name]
  );
  await db.query('INSERT INTO server_config(guild_id) VALUES($1) ON CONFLICT(guild_id) DO NOTHING', [guildId]);

  if (interaction.commandName === 'high-commands-ranks') {
    const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
    const roles = await db.query('SELECT role_id,command FROM high_command_roles WHERE guild_id=$1 ORDER BY role_id,command', [guildId]);
    const summary = roles.rows.length
      ? roles.rows.map((r) => `<@&${r.role_id}> → **${r.command}**`).join('\n')
      : 'No high command roles configured.';
    return interaction.editReply({
      embeds: [branded('LIFE POINT | HIGH COMMAND PERMISSIONS',
        `Configure which staff roles can access high-level moderation commands.\n\n**Commands**\n• Ban\n• Timeout\n• Disconnect\n• Kick\n\n**Current access**\n${summary}\n\nSelect role(s), then choose the commands each role can use.`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`hc:next:${interaction.user.id}`).setLabel('NEXT').setStyle(ButtonStyle.Primary)
      )],
    });
  }
  if (interaction.commandName === 'mod-settings') {
    const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
    const result = await db.query('SELECT * FROM server_config WHERE guild_id=$1', [guildId]);
    const settings = result.rows[0];
    return interaction.editReply({
      embeds: [branded('LIFE POINT | Moderation settings',
        `Log channel: ${settings.log_channel_id ? `<#${settings.log_channel_id}>` : 'Not set'}\nLog notifications: **${settings.notifications_enabled ? 'On' : 'Off'}**\nCase log delivery: **${settings.case_logging_enabled ? 'On' : 'Off'}**\nAppeals: **${settings.appeals_enabled ? 'On' : 'Off'}**\n\nCase records remain stored for audit and history. Both log controls must be on for channel delivery. Changes are saved immediately.`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`setting:notifications:${interaction.user.id}`).setLabel('Toggle notifications').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`setting:case_logging:${interaction.user.id}`).setLabel('Toggle case logging').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`setting:appeals:${interaction.user.id}`).setLabel('Toggle appeals').setStyle(ButtonStyle.Secondary)
      )],
    });
  }
  if (interaction.commandName === 'mod-logs') {
    const { ActionRowBuilder, ChannelSelectMenuBuilder, ChannelType, ButtonBuilder, ButtonStyle } = require('discord.js');
    const current = await db.query('SELECT log_channel_id FROM server_config WHERE guild_id=$1', [guildId]);
    return interaction.editReply({
      embeds: [branded('LIFE POINT | Moderation log channel',
        `Current channel: ${current.rows[0].log_channel_id ? `<#${current.rows[0].log_channel_id}>` : 'Not configured'}\nChoose a text channel below, or clear the destination.`)],
      components: [
        new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
          .setCustomId(`logs:channel:${interaction.user.id}`).setPlaceholder('Select a log channel')
          .setChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1)),
        new ActionRowBuilder().addComponents(new ButtonBuilder()
          .setCustomId(`logs:clear:${interaction.user.id}`).setLabel('Clear log channel').setStyle(ButtonStyle.Danger))
      ],
    });
  }
  if (interaction.commandName === 'command-settings') {
    const { ActionRowBuilder, StringSelectMenuBuilder } = require('discord.js');
    const settings = (await db.query('SELECT commands_enabled FROM server_config WHERE guild_id=$1', [guildId])).rows[0];
    const names = ['ban','unban','timeout','untimeout','kick','disconnect'];
    const options = names.map((name) => ({
      label: `/${name}`,
      value: name,
      description: `Currently ${settings.commands_enabled[name] === false ? 'disabled' : 'enabled'}`,
      default: settings.commands_enabled[name] !== false
    }));
    return interaction.editReply({
      embeds: [branded('LIFE POINT | Command access',
        'Select commands to enable. Unselected commands are disabled. This only controls bot command availability; it never grants Discord permissions.')],
      components: [new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder().setCustomId(`commands:enabled:${interaction.user.id}`).setMinValues(0).setMaxValues(names.length).addOptions(options)
      )],
    });
  }
  if (interaction.commandName === 'global-settings') {
    const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
    const state = (await db.query('SELECT registered,global_bans_enabled FROM servers WHERE guild_id=$1', [guildId])).rows[0];
    return interaction.editReply({
      embeds: [branded('LIFE POINT | Network participation',
        `Registered: **${state.registered ? 'Yes' : 'No'}**\nGlobal ban enforcement: **${state.global_bans_enabled ? 'Enabled' : 'Disabled'}**\n\nRegistration is explicit and enables the default network policy. Only registered servers with global bans enabled are enforcement targets. The bot must also be present with Ban Members permission.`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`global:register:${interaction.user.id}`).setLabel(state.registered ? 'Unregister server' : 'Register server').setStyle(state.registered ? ButtonStyle.Danger : ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`global:enabled:${interaction.user.id}`).setLabel(state.global_bans_enabled ? 'Disable global bans' : 'Enable global bans').setStyle(ButtonStyle.Primary).setDisabled(!state.registered)
      )],
    });
  }
  if (interaction.commandName === 'staff-ranks') {
    const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
    for (const name of ['Owner', 'Administrator', 'High Command', 'Moderator', 'Trial Moderator']) {
      await db.query('INSERT INTO staff_ranks(guild_id,name) VALUES($1,$2) ON CONFLICT(guild_id,name) DO NOTHING', [guildId, name]);
    }
    const ranks = await db.query('SELECT name,role_id,command_access FROM staff_ranks WHERE guild_id=$1 ORDER BY id', [guildId]);
    const summary = ranks.rows.length
      ? ranks.rows.map((r) => `**${r.name}** — ${r.role_id ? `<@&${r.role_id}>` : 'no role'} — ${r.command_access.join(', ') || 'no custom command access'}`).join('\n')
      : 'No staff ranks configured yet. Start with the default ranks below or create a custom rank.';
    return interaction.editReply({
      embeds: [branded('LIFE POINT | Staff ranks',
        `**Default rank templates:** Owner, Administrator, High Command, Moderator, Trial Moderator\n\n${summary}\n\nRank permissions are additional gates only; they never override Discord permissions or role hierarchy.`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`rank:create:${interaction.user.id}`).setLabel('Create rank').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`rank:assign:${interaction.user.id}`).setLabel('Assign role').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`rank:permissions:${interaction.user.id}`).setLabel('Edit access').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`rank:rename:${interaction.user.id}`).setLabel('Rename rank').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`rank:remove:${interaction.user.id}`).setLabel('Remove rank').setStyle(ButtonStyle.Danger)
      )],
    });
  }
}

module.exports = { commands, execute };
