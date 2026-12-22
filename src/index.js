
require('dotenv').config();
const { Client, GatewayIntentBits, Events } = require('discord.js');
const { loadConfig } = require('./config');
const { getPool, closePool } = require('./database/pool');
const { migrate } = require('./database/migrate');
const { registerCommands } = require('./register-commands');
const { handleInteraction, commandHandlers } = require('./events/interactionCreate');
const { handleMessage } = require('./events/messageCreate');
const { handleGuildCreate, ensureGuild } = require('./events/guildCreate');
const { recoverPendingGlobalBans } = require('./services/moderation');
const { startApi } = require('./api');

async function start() {
  const config = loadConfig();
  const db = getPool();
  await db.query('SELECT 1');
  console.info('[startup] PostgreSQL connection verified');
  await migrate();

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent
    ]
  });

  client.commands = commandHandlers;
  const context = { client, db };

  client.once(Events.ClientReady, async (readyClient) => {
    console.info(`[discord] LIFE POINT online as ${readyClient.user.tag}; ${readyClient.guilds.cache.size} guilds`);

    // Start LifePilot dashboard API
    try {
      startApi(readyClient);
      console.info('[api] LifePilot dashboard API started');
    } catch (error) {
      console.error('[api] Failed to start dashboard API:', error);
    }

    for (const guild of readyClient.guilds.cache.values()) {
      try {
        await ensureGuild(guild, db);
      } catch (error) {
        console.error(`[startup] Failed to initialize server ${guild.id}:`, error.message);
      }
    }

    try {
      await recoverPendingGlobalBans({ db, client: readyClient });
    } catch (error) {
      console.error('[startup] Could not recover pending global enforcement:', error);
    }
  });

  client.on(Events.InteractionCreate, (interaction) => handleInteraction(interaction, context));

  client.on(Events.MessageCreate, (message) => {
    handleMessage(message, { db }).catch((error) => {
      console.error(`[message] Command failed in guild ${message.guildId || 'DM'}:`, error);
      if (message.guild) {
        message.reply({
          content: 'That command failed. Please try again or contact a server administrator.',
          allowedMentions: { parse: [] }
        }).catch((replyError) => console.error('[message] Could not deliver error response:', replyError.message));
      }
    });
  });

  client.on(Events.GuildCreate, (guild) => handleGuildCreate(guild, context).catch((error) => {
    console.error(`[discord] Failed to initialize server ${guild.id}:`, error);
  }));

  client.on(Events.Error, (error) => console.error('[discord] Client error:', error));
  client.on(Events.Warn, (warning) => console.warn('[discord] Warning:', warning));

  await registerCommands();
  await client.login(config.token);

  let shuttingDown = false;

  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`[shutdown] Received ${signal}; closing Discord and PostgreSQL connections`);
    client.destroy();

    try {
      await closePool();
      process.exitCode = 0;
    } catch (error) {
      console.error('[shutdown] Failed to close PostgreSQL pool:', error);
      process.exitCode = 1;
    }
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  process.on('unhandledRejection', (error) => console.error('[process] Unhandled rejection:', error));

  process.on('uncaughtException', (error) => {
    console.error('[process] Uncaught exception; shutting down:', error);
    shutdown('uncaughtException');
  });
}

if (require.main === module) {
  start().catch(async (error) => {
    console.error('[startup] LIFE POINT failed to start:', error);
    try {
      await closePool();
    } catch (closeError) {
      console.error('[startup] Pool close failed:', closeError.message);
    }
    process.exitCode = 1;
  });
}

module.exports = { start };

