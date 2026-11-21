import 'dotenv/config';
import { Client } from 'pg';
import { spawnSync } from 'node:child_process';

function getTestDatabaseUrl() {
  const baseUrl = process.env.DATABASE_URL;

  if (!baseUrl) {
    throw new Error('DATABASE_URL is not set.');
  }

  const url = new URL(baseUrl);
  url.pathname = '/propeledu_test';
  return url.toString();
}

const testDatabaseUrl = getTestDatabaseUrl();

const client = new Client({
  connectionString: testDatabaseUrl,
  ssl: false,
});

try {
  await client.connect();

  await client.query(`
    TRUNCATE TABLE
      recordings,
      progress,
      student_profiles,
      users,
      word_references,
      audio_cache
    RESTART IDENTITY
    CASCADE
  `);

  await client.end();

  const result = spawnSync(
    process.execPath,
    ['--conditions=postgres-test', 'test/integration.test.mjs'],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        DATABASE_URL: testDatabaseUrl,
        NODE_ENV: 'development',
      },
    },
  );

  process.exit(result.status ?? 1);
} catch (error) {
  try {
    await client.end();
  } catch { }

  console.error('PostgreSQL test setup failed:');
  console.error(error);
  process.exit(1);
}
