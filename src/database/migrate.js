require('dotenv').config();
const fs = require('node:fs/promises');
const path = require('node:path');
const { getPool, closePool } = require('./pool');

async function migrate() {
  const db = getPool();
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  const dir = path.resolve(__dirname, '../../migrations');
  const files = (await fs.readdir(dir)).filter((file) => file.endsWith('.sql')).sort();
  for (const filename of files) {
    const exists = await db.query('SELECT 1 FROM schema_migrations WHERE filename = $1', [filename]);
    if (exists.rowCount) continue;
    const sql = await fs.readFile(path.join(dir, filename), 'utf8');
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations(filename) VALUES ($1)', [filename]);
      await client.query('COMMIT');
      console.info(`[db] Applied migration ${filename}`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

if (require.main === module) {
  migrate().catch((error) => {
    console.error('[db] Migration failed:', error);
    process.exitCode = 1;
  }).finally(closePool);
}

module.exports = { migrate };
