// Local, expendable integration database only. Never use this to deploy.
import 'dotenv/config';

const url = new URL(process.env.DATABASE_URL || '');
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
  throw new Error('Refusing to use a non-local PostgreSQL server.');
}
url.pathname = '/propeledu_test';
process.env.DATABASE_URL = url.toString();
process.env.NODE_ENV = 'development';
process.env.PORT = '8081';
process.env.CARE_ACCESS_ENFORCED = 'true';
process.env.CARE_FREE_ACCESS_ENABLED = 'true';
process.env.CARE_FREE_DAILY_EVALUATIONS = '5';
process.env.CARE_FREE_DAILY_TTS_REQUESTS = '50';

const { pool } = await import('../src/db.js');
try {
  const identity = await pool.query('SELECT current_database() AS name');
  if (identity.rows[0]?.name !== 'propeledu_test') {
    throw new Error('Actual database is not propeledu_test.');
  }
  const { enforced } = await import('../src/services/careAccess.js');
  const { individualLearningPolicy } = await import('../src/services/freeAnimalPolicy.js');
  const access = individualLearningPolicy({}, { owner: true, delegated: false, enabled: enforced() && process.env.CARE_FREE_ACCESS_ENABLED === 'true' });
  if (access?.access_mode !== 'individual_free' || !access.free_groups?.includes('level1.animals')) {
    throw new Error('Free animal policy is not loaded or enabled.');
  }
  const { createApp } = await import('../src/app.js');
  const server = createApp().listen(8081, '127.0.0.1', () => {
    console.log('LOCAL FREE ANIMALS BACKEND: http://127.0.0.1:8081');
    console.log('Database verified: propeledu_test');
    console.log('Access mode verified: individual_free / level1.animals');
    console.log('CARE_ACCESS_ENFORCED=true; CARE_FREE_ACCESS_ENABLED=true');
    console.log('Test limits: 5 evaluations / 50 TTS requests per account/day.');
  });
  server.on('error', async (error) => {
    console.error('Local test server could not bind port 8081:', error.message);
    await pool.end();
    process.exitCode = 1;
  });
} catch (error) {
  await pool.end();
  throw error;
}
