import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveLocalUser } from '../src/services/authIdentity.js';

const row = (email, uid, options = {}) => ({
  id: 'user-' + email, email, auth_provider_id: uid, role: 'user',
  gender: 'male', email_verification_required: false, ...options,
});
const token = (email, uid, emailVerified = true) => ({ email, uid, emailVerified });
const code = expected => error => error.statusCode === 403 && error.details?.code === expected;

// Explicit SQL contract fake; the real runner tests the queries against PostgreSQL.
function fakeDb(initial = []) {
  const rows = structuredClone(initial);
  const statements = [];
  const db = {
    rows, statements,
    async query(sql, values) {
      statements.push(sql);
      if (/^SELECT/.test(sql)) {
        const [uid, email] = values;
        return { rows: rows.filter(r => r.auth_provider_id === uid || r.email.toLowerCase() === email) };
      }
      if (/^UPDATE/.test(sql)) {
        assert.match(sql, /auth_provider_id IS NULL/);
        const [uid, id, email] = values;
        const r = rows.find(r => r.id === id && r.auth_provider_id === null && r.email.toLowerCase() === email);
        if (!r) return { rows: [] };
        if (rows.some(r => r.auth_provider_id === uid)) throw Object.assign(new Error(), { code: '23505' });
        r.auth_provider_id = uid;
        r.email_verification_required = true;
        return { rows: [r] };
      }
      if (/^INSERT/.test(sql)) {
        assert.match(sql, /ON CONFLICT DO NOTHING/);
        const [email, uid, role] = values;
        if (rows.some(r => r.email === email || r.auth_provider_id === uid)) return { rows: [] };
        const r = row(email, uid, { role, email_verification_required: true });
        rows.push(r);
        return { rows: [r] };
      }
      throw new Error('Unexpected SQL');
    },
  };
  return db;
}

test('unverified new identity cannot create a local account, including bootstrap admin', async () => {
  const db = fakeDb();
  await assert.rejects(resolveLocalUser(db, token('admin@example.com', 'evil', false), {
    bootstrapAdminEmails: ['admin@example.com'],
  }), code('EMAIL_VERIFICATION_REQUIRED'));
  assert.equal(db.rows.length, 0);
});
test('verified new user is bound and email normalized; future unverified token denied', async () => {
  const db = fakeDb();
  const result = await resolveLocalUser(db, token(' HELLO@example.com ', 'uid-a'));
  assert.equal(result.email, 'hello@example.com');
  assert.equal(result.emailVerified, true);
  assert.equal(result.firebaseUid, 'uid-a');
  assert.equal(db.rows[0].email_verification_required, true);
  await assert.rejects(resolveLocalUser(db, token('hello@example.com', 'uid-a', false)), code('EMAIL_VERIFICATION_REQUIRED'));
});
test('verified configured bootstrap address can provision admin', async () => {
  const result = await resolveLocalUser(fakeDb(), token('ADMIN@example.com', 'uid-a'), {
    bootstrapAdminEmails: ['admin@example.com'],
  });
  assert.equal(result.role, 'admin');
});
test('different UID never replaces existing account, even with verified email', async () => {
  const db = fakeDb([row('admin@example.com', 'original', { role: 'admin' })]);
  for (const verified of [true, false]) {
    await assert.rejects(resolveLocalUser(db, token('admin@example.com', 'other', verified)), code('AUTH_IDENTITY_CONFLICT'));
  }
  assert.equal(db.rows[0].auth_provider_id, 'original');
  assert.ok(db.statements.every(sql => sql.startsWith('SELECT')));
});
test('existing UID with changed email cannot silently change or create account', async () => {
  const db = fakeDb([row('old@example.com', 'original')]);
  await assert.rejects(resolveLocalUser(db, token('new@example.com', 'original')), code('AUTH_IDENTITY_CONFLICT'));
  assert.equal(db.rows.length, 1);
});
test('unbound legacy record can only be linked after verification', async () => {
  const db = fakeDb([row('Legacy@example.com', null)]);
  await assert.rejects(resolveLocalUser(db, token('legacy@example.com', 'uid-a', false)), code('EMAIL_VERIFICATION_REQUIRED'));
  const result = await resolveLocalUser(db, token('legacy@example.com', 'uid-a'));
  assert.equal(result.id, 'user-Legacy@example.com');
  assert.equal(db.rows[0].auth_provider_id, 'uid-a');
  assert.equal(db.rows[0].email_verification_required, true);
});
test('legacy bound unverified account is compatible only until strict flag enabled', async () => {
  const db = fakeDb([row('legacy@example.com', 'uid-a')]);
  const result = await resolveLocalUser(db, token('legacy@example.com', 'uid-a', false));
  assert.equal(result.emailVerified, false);
  await assert.rejects(resolveLocalUser(db, token('legacy@example.com', 'uid-a', false), {
    requireVerifiedEmail: true,
  }), code('EMAIL_VERIFICATION_REQUIRED'));
});
test('new managed teacher requires proof of email even in compatibility mode', async () => {
  const db = fakeDb([row('teacher@example.com', 'teacher', { email_verification_required: true })]);
  await assert.rejects(resolveLocalUser(db, token('teacher@example.com', 'teacher', false)), code('EMAIL_VERIFICATION_REQUIRED'));
  const result = await resolveLocalUser(db, token('teacher@example.com', 'teacher'));
  assert.equal(result.id, db.rows[0].id);
});
test('duplicate normalized rows fail closed', async () => {
  const db = fakeDb([row('Foo@example.com', null), row('foo@example.com', 'bar')]);
  await assert.rejects(resolveLocalUser(db, token('foo@example.com', 'bar')), code('AUTH_IDENTITY_CONFLICT'));
});
test('concurrent insert of same email cannot replace the winner', async () => {
  const db = fakeDb();
  const results = await Promise.allSettled([
    resolveLocalUser(db, token('same@example.com', 'first')),
    resolveLocalUser(db, token('same@example.com', 'second')),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter(r => r.status === 'rejected').length, 1);
  assert.equal(db.rows.length, 1);
});
test('concurrent legacy bind cannot overwrite winner', async () => {
  const db = fakeDb([row('legacy@example.com', null)]);
  const results = await Promise.allSettled([
    resolveLocalUser(db, token('legacy@example.com', 'first')),
    resolveLocalUser(db, token('legacy@example.com', 'second')),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter(r => r.status === 'rejected').length, 1);
});
