const { PermissionFlagsBits } = require('discord.js');

function isAdministrator(member) {
  return Boolean(member?.permissions?.has(PermissionFlagsBits.Administrator));
}

function canConfigure(member) {
  return isAdministrator(member);
}

function hasHighCommandRole(member, command, roleRows = []) {
  if (isAdministrator(member)) return true;
  return roleRows.some((row) => row.command === command && member.roles.cache.has(row.role_id));
}

function hierarchyCheck(guild, moderator, target) {
  if (!guild.members.me) return 'The bot member is not available in this server.';
  if (target.id === guild.ownerId) return 'The server owner cannot be moderated.';
  if (moderator.id !== guild.ownerId && target.roles.highest.position >= moderator.roles.highest.position) {
    return 'Your highest role must be above the target’s highest role.';
  }
  if (target.roles.highest.position >= guild.members.me.roles.highest.position) {
    return 'The bot’s highest role must be above the target’s highest role.';
  }
  return null;
}

module.exports = { isAdministrator, canConfigure, hasHighCommandRole, hierarchyCheck };
