const { Pool } = require('pg');

let pool;

function getPool() {
  if (!pool) {
    let databaseUrl = process.env.DATABASE_URL
      || process.env.DATABASE_PRIVATE_URL
      || process.env.POSTGRES_URL
      || process.env.POSTGRESQL_URL;
    if (!databaseUrl && process.env.PGHOST) {
      const port = process.env.PGPORT || '5432';
      const user = encodeURIComponent(process.env.PGUSER || 'postgres');
      const password = process.env.PGPASSWORD ? `:${encodeURIComponent(process.env.PGPASSWORD)}` : '';
      const database = encodeURIComponent(process.env.PGDATABASE || 'postgres');
      databaseUrl = `postgres://${user}${password}@${process.env.PGHOST}:${port}/${database}`;
    }
    if (!databaseUrl) throw new Error('DATABASE_URL is required');
    pool = new Pool({
      connectionString: databaseUrl,
      ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : undefined,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000
    });
    pool.on('error', (error) => console.error('[db] Unexpected idle client error:', error.message));
  }
  return pool;
}

async function query(text, params) {
  return getPool().query(text, params);
}

async function closePool() {
  if (pool) {
    const current = pool;
    pool = undefined;
    await current.end();
  }
}

module.exports = { getPool, query, closePool };
