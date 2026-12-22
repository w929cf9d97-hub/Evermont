const { commandModules, commandHandlers } = require('../commands');
const { executeComponent, executeModal } = require('../interactions');
const { errorEmbed } = require('../utils/embeds');

async function handleInteraction(interaction, context) {
  try {
    if (interaction.isChatInputCommand()) {
      const handler = commandHandlers.get(interaction.commandName);
      if (!handler) return interaction.reply({ content: 'This command is not available.', ephemeral: true });
      return await handler(interaction, context);
    }
    if (interaction.isButton() || interaction.isStringSelectMenu() || interaction.isRoleSelectMenu() || interaction.isChannelSelectMenu()) {
      return await executeComponent(interaction, context);
    }
    if (interaction.isModalSubmit()) return await executeModal(interaction, context);
  } catch (error) {
    console.error(`[interaction] ${interaction.commandName || interaction.customId || 'unknown'} failed:`, error);
    const response = { embeds: [errorEmbed('The request could not be completed. No success is being reported. Please retry or contact a server administrator.')], ephemeral: true };
    if (interaction.deferred || interaction.replied) {
      try { await interaction.followUp(response); } catch (followupError) {
        console.error('[interaction] Could not deliver error response:', followupError.message);
      }
    } else if (interaction.isModalSubmit()) {
      try { await interaction.reply(response); } catch (replyError) {
        console.error('[interaction] Could not deliver modal error response:', replyError.message);
      }
    } else {
      try { await interaction.reply(response); } catch (replyError) {
        console.error('[interaction] Could not deliver error response:', replyError.message);
      }
    }
  }
}

module.exports = { handleInteraction, commandModules, commandHandlers };
