import 'dotenv/config';

import { Client } from 'pg';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';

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

const migrations = [
  '../migrations/0002_expand-levels-to-10.sql',
  '../migrations/20261010_teacher_portal.sql',
  '../migrations/20261013_teacher_portal_completion.sql',
  '../migrations/20261216_allow_level_zero.sql',
  '../migrations/20261217_add_level0_progress.sql',
  '../migrations/20261220_workspace_join_code.sql',
];

try {
  await client.connect();

  // ---------------------------------------------------------------
  // Bring the test database schema up to the same version as
  // the production/local PropelEdu database.
  // ---------------------------------------------------------------

  for (const migration of migrations) {
    const sql = await readFile(
      new URL(migration, import.meta.url),
      'utf8',
    );

    const cleanSql = sql.replace(/^\uFEFF/, '');

    const upSql = cleanSql
      .split(/--\s*Down Migration/i)[0]
      .trim();

    await client.query(upSql);

    console.log(
      `Applied test migration: ${migration.split('/').pop()}`
    );
  }

  // ---------------------------------------------------------------
  // Clean previous test data.
  //
  // CASCADE also handles dependent Care/Teacher Portal tables.
  // ---------------------------------------------------------------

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
        CARE_ACCESS_ENFORCED: 'false',
      },
    },
  );

  process.exit(result.status ?? 1);
} catch (error) {
  try {
    await client.end();
  } catch {
    // Ignore shutdown errors.
  }

  console.error('PostgreSQL test setup failed:');
  console.error(error);

  process.exit(1);
}