const { audit } = require('../services/audit');

async function ensureGuild(guild, db) {
  await db.query(
    'INSERT INTO servers(guild_id,name) VALUES($1,$2) ON CONFLICT(guild_id) DO UPDATE SET name=EXCLUDED.name,updated_at=NOW()',
    [guild.id, guild.name]
  );
  await db.query('INSERT INTO server_config(guild_id) VALUES($1) ON CONFLICT(guild_id) DO NOTHING', [guild.id]);
}

async function handleGuildCreate(guild, { db }) {
  await ensureGuild(guild, db);
  await audit(guild.id, null, 'bot_joined_server', { name: guild.name });
  console.info(`[discord] Joined server ${guild.id} (${guild.name}); global participation remains off by default`);
}

module.exports = { handleGuildCreate, ensureGuild };
