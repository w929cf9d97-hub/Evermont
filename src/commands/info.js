const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { branded } = require('../utils/embeds');

const commands = [
  new SlashCommandBuilder().setName('help').setDescription('Show LIFE POINT commands and configuration help'),
  new SlashCommandBuilder().setName('ping').setDescription('Check bot and database latency'),
  new SlashCommandBuilder().setName('bot-info').setDescription('Show information about LIFE POINT'),
  new SlashCommandBuilder().setName('server-info').setDescription('Show information about this server'),
  new SlashCommandBuilder().setName('user-info').setDescription('Show information about a Discord user')
    .addUserOption((o) => o.setName('user').setDescription('User to inspect').setRequired(true))
];

async function execute(interaction, { client, db }) {
  const name = interaction.commandName;
  if (name === 'help') {
    return interaction.reply({
      embeds: [branded('LIFE POINT | Command center',
        '**Moderation:** `/ban`, `/unban`, `/timeout`, `/untimeout`, `/kick`, `/disconnect`\n' +
        '**Network & records:** `/moderation-history`, `/lookup`, `/appeal`, `/appeals`, `/appeal-review`\n' +
        '**Configuration:** `/high-commands-ranks`, `/mod-settings`, `/mod-logs`, `/staff-ranks`, `/command-settings`, `/global-settings`\n' +
        '**Utilities:** `/ping`, `/bot-info`, `/server-info`, `/user-info`\n\n' +
        'Global enforcement only targets guilds that have explicitly registered and enabled global bans.')],
      ephemeral: true
    });
  }
  if (name === 'ping') {
    await interaction.deferReply({ ephemeral: true });
    const started = Date.now();
    await db.query('SELECT 1');
    return interaction.editReply({
      embeds: [branded('LIFE POINT | System status', `Discord websocket: **${client.ws.ping} ms**\nDatabase: **${Date.now() - started} ms**\nStatus: **Operational**`)],
    });
  }
  if (name === 'bot-info') {
    return interaction.reply({
      embeds: [branded('LIFE POINT | Network',
        `Serving **${client.guilds.cache.size}** Discord servers\nCommands: **${client.commands.size}**\nUptime: <t:${Math.floor(Date.now() / 1000 - process.uptime())}:R>\n\nGlobal enforcement is limited to participating servers with global bans enabled.`)],
      ephemeral: true
    });
  }
  if (!interaction.guild) return interaction.reply({ content: 'This command must be used in a server.', ephemeral: true });
  if (name === 'server-info') {
    await interaction.deferReply({ ephemeral: true });
    const g = interaction.guild;
    const row = await db.query('SELECT registered, global_bans_enabled FROM servers WHERE guild_id=$1', [g.id]);
    const network = row.rows[0];
    return interaction.editReply({
      embeds: [branded(`LIFE POINT | ${g.name}`,
        `Server ID: \`${g.id}\`\nMembers: **${g.memberCount}**\nCreated: <t:${Math.floor(g.createdTimestamp / 1000)}:D>\nNetwork registered: **${network?.registered ? 'Yes' : 'No'}**\nGlobal bans enabled: **${network?.global_bans_enabled ? 'Yes' : 'No'}**`)],
    });
  }
  const user = interaction.options.getUser('user');
  await interaction.deferReply({ ephemeral: true });
  let member = null;
  try { member = await interaction.guild.members.fetch(user.id); } catch {}
  const embed = branded(`LIFE POINT | ${user.username}`,
    `User ID: \`${user.id}\`\nAccount created: <t:${Math.floor(user.createdTimestamp / 1000)}:R>\nServer member: **${member ? 'Yes' : 'No'}**${member ? `\nJoined: <t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : ''}`);
  embed.setThumbnail(user.displayAvatarURL());
  return interaction.editReply({ embeds: [embed] });
}

module.exports = { commands, execute };
