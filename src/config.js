function loadConfig(env = process.env) {
  const token = env.DISCORD_TOKEN || env.DISCORD_BOT_TOKEN || env.BOT_TOKEN || env.TOKEN;
  const clientId = env.DISCORD_CLIENT_ID || env.DISCORD_APPLICATION_ID || env.APPLICATION_ID || env.CLIENT_ID;
  let databaseUrl = env.DATABASE_URL || env.DATABASE_PRIVATE_URL || env.POSTGRES_URL || env.POSTGRESQL_URL;
  if (!databaseUrl && env.PGHOST) {
    const port = env.PGPORT || '5432';
    const user = encodeURIComponent(env.PGUSER || 'postgres');
    const password = env.PGPASSWORD ? `:${encodeURIComponent(env.PGPASSWORD)}` : '';
    const database = encodeURIComponent(env.PGDATABASE || 'postgres');
    databaseUrl = `postgres://${user}${password}@${env.PGHOST}:${port}/${database}`;
  }
  const missing = [];
  if (!token) missing.push('DISCORD_TOKEN');
  if (!databaseUrl) missing.push('DATABASE_URL');
  if (missing.length) throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  return {
    token,
    clientId,
    databaseUrl,
    nodeEnv: env.NODE_ENV || 'development'
  };
}

module.exports = { loadConfig };
