import pg from '#pg';
import { config } from './config.js';

const { Pool } = pg;

const databaseConfig = config.dbUnixSocket
  ? {
    host: config.dbUnixSocket,
    user: config.dbUser,
    password: config.dbPassword,
    database: config.dbName,
  }
  : {
    connectionString: config.databaseUrl,
    ssl: config.databaseSsl
      ? { rejectUnauthorized: false }
      : false,
  };

export const pool = new Pool({
  ...databaseConfig,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

pool.on('error', (err) => {
  console.error('[db] unexpected pool error', err);
});

/** Run `fn` inside a single transaction (BEGIN / COMMIT / ROLLBACK). */
export async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
