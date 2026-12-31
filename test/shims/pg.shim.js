// TEST-ONLY shim, loaded instead of the real "pg" package via the "#pg"
// subpath import when running with `node --conditions=test`.
//
// It creates an in-memory PostgreSQL database using pg-mem,
// loads the base schema, then applies the same migrations used
// by the real PropelEdu database.

import { newDb } from 'pg-mem';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const db = newDb({
  autoCreateForeignKeyIndices: true,
});

db.public.registerFunction({
  name: 'gen_random_uuid',
  returns: 'uuid',
  implementation: () => crypto.randomUUID(),
  impure: true,
});

// Support the PostgreSQL UTC day grouping used by admin reporting.
db.public.registerFunction({
  name: 'date_trunc',
  args: ['text', 'timestamptz', 'text'],
  returns: 'timestamptz',
  implementation: (unit, value, zone) => {
    if (unit !== 'day' || zone !== 'UTC') throw new Error('Unsupported date_trunc in test shim');
    const date = new Date(value);
    date.setUTCHours(0, 0, 0, 0);
    return date;
  },
});
function cleanSqlForPgMem(sql) {
  return sql
    .replace(/CREATE EXTENSION[\s\S]*?;/gi, '')
    .replace(
      /CREATE OR REPLACE FUNCTION set_updated_at[\s\S]*?\$\$\s*LANGUAGE\s+plpgsql\s*;/gi,
      '',
    )
    .replace(
      /CREATE TRIGGER[\s\S]*?EXECUTE FUNCTION set_updated_at\(\)\s*;/gi,
      '',
    )

    // pg-mem does not implement PostgreSQL advisory locks.
    .replace(
      /SELECT\s+pg_advisory_xact_lock\s*\([^;]*\)\s*;/gi,
      '',
    )

    // pg-mem does not implement PostgreSQL array containment (<@).
    // These are DB constraints only; real PostgreSQL still keeps them.
    .replace(
      /,\s*CHECK\s*\(\s*(?:enabled_levels|allowed_levels)\s*<@\s*ARRAY\[[^\]]*\]\s*\)/gi,
      '',
    )

    .replace(/\bBEGIN\s*;/gi, '')
    .replace(/\bCOMMIT\s*;/gi, '');
}

function applySqlFile(filePath) {
  let sql = fs.readFileSync(filePath, 'utf8');
  sql = cleanSqlForPgMem(sql);

  if (sql.trim()) {
    db.public.none(sql);
  }
}

// ------------------------------------------------------------------
// Base PropelEdu schema
// ------------------------------------------------------------------

applySqlFile(
  path.join(__dirname, '../fixtures/propeledu_schema.sql'),
);

// ------------------------------------------------------------------
// Production migrations
// Keep this order identical to the real database migration order.
// ------------------------------------------------------------------

const migrationsDir = path.join(__dirname, '../../migrations');

const migrations = [
  '0002_expand-levels-to-10.sql',
  '20261010_teacher_portal.sql',
  '20261013_teacher_portal_completion.sql',
  '20261216_allow_level_zero.sql',
  '20261217_add_level0_progress.sql',
  '20261225_free_animal_usage.sql',
  '20261226_auth_email_verification.sql',
];

for (const migration of migrations) {
  applySqlFile(path.join(migrationsDir, migration));
}

const { Pool } = db.adapters.createPg();

export { Pool };
export default { Pool };