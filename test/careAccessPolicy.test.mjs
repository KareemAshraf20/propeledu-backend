import test from 'node:test';
import assert from 'node:assert/strict';
import { studentAccess, learningAccess, workspaceAccess, workspaceForUser } from '../src/services/careAccess.js';

assert.ok(process.execArgv.includes('--conditions=test'), 'Use the test condition');
const teacher = { id: 'teacher', role: 'user' };
const base = {
  user_id: 'guardian', workspace_id: 'workspace', workspace_active: true,
  member_role: 'teacher', assignment_active: true, status: 'active',
  specialist_enabled: true, expires_at: null, ai_enabled: true,
  allowed_levels: [1], enabled_levels: [1],
};
const db = row => ({ query: async () => ({ rows: [row] }) });
const forbidden = { statusCode: 403 };

test('currently assigned teacher reads and writes but cannot manage the child', async () => {
  const row = db(base);
  const result = await studentAccess(teacher, 'child', { write: true, db: row });
  assert.equal(result.permissions.assigned_teacher, true);
  assert.equal(result.permissions.historical_teacher, false);
  assert.equal(result.permissions.manage, false);
  const access = await learningAccess(teacher, 'child', row);
  assert.equal(access.delegated, true);
  assert.deepEqual(access.allowed_levels, [1]);
  await assert.rejects(studentAccess(teacher, 'child', { manage: true, db: row }), forbidden);
});

for (const [label, change] of Object.entries({
  'historical assignment only': { assignment_active: false, assignment_history: true, can_view_history: true },
  'never assigned': { assignment_active: false },
  'disabled membership': { member_role: null },
  'inactive workspace': { workspace_active: false },
  'pending child': { status: 'pending' },
  'archived child': { status: 'archived' },
  'specialist not enabled': { specialist_enabled: false },
  'missing entitlement': { specialist_enabled: null, expires_at: null },
  'expired package': { expires_at: '2000-01-01T00:00:00Z' },
  'invalid expiry': { expires_at: 'invalid' },
})) {
  test('teacher denied: ' + label, async () => {
    const row = db({ ...base, ...change });
    await assert.rejects(studentAccess(teacher, 'child', { db: row }), forbidden);
    await assert.rejects(studentAccess(teacher, 'child', { write: true, db: row }), forbidden);
    await assert.rejects(learningAccess(teacher, 'child', row), forbidden);
  });
}
test('guardian, manager and admin retain archived data but the old teacher does not', async () => {
  const row = { ...base, assignment_active: false, status: 'archived', specialist_enabled: false };
  for (const [user, memberRole] of [
    [{ id: 'guardian', role: 'user' }, null],
    [{ id: 'manager', role: 'user' }, 'manager'],
    [{ id: 'admin', role: 'admin' }, null],
  ]) {
    const source = db({ ...row, member_role: memberRole });
    const detail = await studentAccess(user, 'child', { db: source });
    assert.equal(detail.permissions.assigned_teacher, false);
    assert.equal(detail.permissions.write, false);
    await learningAccess(user, 'child', source);
  }
});
test('a former teacher who owns the child retains only the separate guardian rights', async () => {
  const row = db({ ...base, user_id: teacher.id, assignment_active: false, specialist_enabled: false });
  const result = await studentAccess(teacher, 'child', { db: row });
  assert.equal(result.permissions.guardian, true);
  assert.equal(result.permissions.write, false);
  const access = await learningAccess(teacher, 'child', row);
  assert.equal(access.owner, true);
  assert.equal(access.delegated, false);
  assert.equal(access.assigned_teacher, false);
});
test('pending link cannot expose existing learning records to manager', async () => {
  const row = db({ ...base, member_role: 'manager', status: 'pending' });
  await assert.rejects(learningAccess({ id: 'manager', role: 'user' }, 'child', row), forbidden);
});
test('teacher never receives join code, manager and admin do', async () => {
  const room = { id: 'workspace', active: true, member_role: 'teacher', join_code: 'test-code' };
  assert.ok(!('join_code' in workspaceForUser(teacher, room)));
  assert.ok(!('join_code' in await workspaceAccess(teacher, room.id, false, db(room))));
  await assert.rejects(workspaceAccess(teacher, room.id, true, db(room)), forbidden);
  assert.equal(workspaceForUser(teacher, { ...room, member_role: 'manager' }).join_code, 'test-code');
  assert.equal(workspaceForUser({ role: 'admin' }, room).join_code, 'test-code');
});
