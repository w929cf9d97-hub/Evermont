require('dotenv').config();
const { REST, Routes } = require('discord.js');
const { commandModules } = require('./events/interactionCreate');
const { loadConfig } = require('./config');

async function registerCommands() {
  const config = loadConfig();
  const commands = commandModules.flatMap((module) => module.commands.map((command) => command.toJSON()));
  const rest = new REST({ version: '10' }).setToken(config.token);
  let clientId = config.clientId;
  if (!clientId) {
    const application = await rest.get(Routes.oauth2CurrentApplication());
    clientId = application.id;
  }
  if (!clientId) throw new Error('Could not determine Discord application ID');
  await rest.put(Routes.applicationCommands(clientId), { body: commands });
  console.info(`[discord] Registered ${commands.length} application commands`);
}

if (require.main === module) {
  registerCommands().catch((error) => {
    console.error('[discord] Command registration failed:', error);
    process.exitCode = 1;
  });
}

module.exports = { registerCommands };
