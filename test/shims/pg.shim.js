// TEST-ONLY shim, loaded instead of the real "pg" package via the "#pg"
// subpath import (see package.json "imports") when running with
// `node --conditions=test`. Provides an in-memory Postgres (pg-mem)
// pre-loaded with the real schema, so tests exercise real SQL without a
// live database server.
import { newDb } from 'pg-mem';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const db = newDb({ autoCreateForeignKeyIndices: true });
db.public.registerFunction({
  name: 'gen_random_uuid',
  returns: 'uuid',
  implementation: () => crypto.randomUUID(),
  impure: true,
});

let schemaSql = fs.readFileSync(path.join(__dirname, '../fixtures/propeledu_schema.sql'), 'utf-8');
// pg-mem doesn't implement CREATE EXTENSION or PL/pgSQL trigger functions;
// they're irrelevant to testing the application's query logic.
schemaSql = schemaSql
  .replace(/CREATE EXTENSION[\s\S]*?;/g, '')
  .replace(/CREATE OR REPLACE FUNCTION set_updated_at[\s\S]*?\$\$ LANGUAGE plpgsql;/g, '')
  .replace(/CREATE TRIGGER[\s\S]*?EXECUTE FUNCTION set_updated_at\(\);/g, '');
db.public.none(schemaSql);

const { Pool } = db.adapters.createPg();

export { Pool };
export default { Pool };
