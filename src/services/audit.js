const { query } = require('../database/pool');

async function audit(guildId, actorId, event, details = {}) {
  await query(
    'INSERT INTO audit_logs(guild_id, actor_id, event, details) VALUES ($1,$2,$3,$4::jsonb)',
    [guildId || null, actorId || null, event, JSON.stringify(details)]
  );
}

module.exports = { audit };
