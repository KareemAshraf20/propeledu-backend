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

  // Never allow this runner to select the production database.
  if (url.pathname !== '/propeledu_test') {
    throw new Error('Refusing to run outside propeledu_test.');
  }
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
  '../migrations/20261225_free_animal_usage.sql',
  '../migrations/20261226_auth_email_verification.sql',
];

function runSuite(file, overrides) {
  const result = spawnSync(
    process.execPath,
    ['--conditions=postgres-test', file],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        DATABASE_URL: testDatabaseUrl,
        NODE_ENV: 'development',
        ...overrides,
      },
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${file} failed (exit=${result.status}, signal=${result.signal})`);
  }
}

try {
  await client.connect();

  // Verify the actual connection, not only the URL, before any schema/data changes.
  const identity = await client.query('SELECT current_database() AS name');
  if (identity.rows[0]?.name !== 'propeledu_test') {
    throw new Error('Refusing to migrate or truncate a non-test database.');
  }
  // Clean existing test data before replaying migrations.
  const testTables = [
    'care_free_animal_usage',
    'care_workspaces',
    'recordings',
    'progress',
    'student_profiles',
    'users',
    'word_references',
    'audio_cache',
  ];

  const { rows: existingTables } = await client.query(
    `SELECT tablename
   FROM pg_tables
   WHERE schemaname = 'public'
   AND tablename = ANY($1::text[])`,
    [testTables]
  );

  const existingNames = new Set(
    existingTables.map(row => row.tablename)
  );

  const tablesToClean = testTables.filter(
    name => existingNames.has(name)
  );

  if (tablesToClean.length > 0) {
    await client.query(`
    TRUNCATE TABLE
      ${tablesToClean.map(name => `public."${name}"`).join(', ')}
    RESTART IDENTITY
    CASCADE
  `);

    console.log('Previous test data cleaned successfully.');
  }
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

  // Clean the isolated test database, including quota counters.
  await client.query(`
    TRUNCATE TABLE
      care_free_animal_usage,
      care_workspaces,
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

  console.log('\n== LEGACY POSTGRES SUITE (access enforcement off) ==');
  runSuite('test/integration.test.mjs', {
    CARE_ACCESS_ENFORCED: 'false',
    CARE_FREE_ACCESS_ENABLED: 'false',
  });

  console.log('\n== FREE ANIMALS POSTGRES SUITE (access enforcement on) ==');
  runSuite('test/freeAnimalApi.postgres.test.mjs', {
    CARE_ACCESS_ENFORCED: 'true',
    CARE_FREE_ACCESS_ENABLED: 'true',
    CARE_FREE_DAILY_EVALUATIONS: '2',
    CARE_FREE_DAILY_TTS_REQUESTS: '2',
    PROPELEDU_FREE_API_TEST: '1',
  });

  console.log('\n== AUTH IDENTITY POSTGRES SUITE ==');
  runSuite('test/authIdentityApi.test.mjs', {
    CARE_ACCESS_ENFORCED: 'true',
    AUTH_REQUIRE_VERIFIED_EMAIL: 'false',
    PROPELEDU_AUTH_API_TEST: '1',
  });

  console.log('\n== CARE PERMISSIONS POSTGRES SUITE ==');
  runSuite('test/carePermissionsApi.test.mjs', {
    CARE_ACCESS_ENFORCED: 'true',
    AUTH_REQUIRE_VERIFIED_EMAIL: 'false',
    PROPELEDU_CARE_API_TEST: '1',
  });

  console.log('\n== ADMIN ANALYTICS POSTGRES SUITE ==');
  runSuite('test/adminAnalyticsApi.test.mjs', {
    PROPELEDU_ANALYTICS_API_TEST: '1',
  });

  console.log('\nALL POSTGRES SUITES PASSED');
} catch (error) {
  try {
    await client.end();
  } catch {
    // Ignore shutdown errors.
  }

  console.error('PostgreSQL test setup or suite failed:');
  console.error(error);
  process.exitCode = 1;
}
