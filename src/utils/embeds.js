const { EmbedBuilder } = require('discord.js');

const COLORS = { primary: 0x263b5a, success: 0x2ecc71, warning: 0xf1c40f, error: 0xe74c3c, neutral: 0x5865f2 };

function branded(title, description, color = COLORS.primary) {
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription(description)
    .setFooter({ text: 'LIFE POINT • Global Moderation Network' })
    .setTimestamp();
}

function errorEmbed(message) {
  return branded('Unable to complete', message, COLORS.error);
}

module.exports = { COLORS, branded, errorEmbed };
