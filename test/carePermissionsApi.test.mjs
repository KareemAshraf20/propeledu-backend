import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';

// Real PostgreSQL runs only through the isolated runner; the in-memory
// condition exercises the same API flow except PostgreSQL-only list queries.
const realPostgres = process.execArgv.includes('--conditions=postgres-test');
assert.ok(realPostgres || process.execArgv.includes('--conditions=test'), 'Use a test condition');
if (realPostgres) {
  assert.equal(process.env.PROPELEDU_CARE_API_TEST, '1');
  assert.equal(new URL(process.env.DATABASE_URL).pathname, '/propeledu_test');
}
process.env.CARE_ACCESS_ENFORCED = 'true';
process.env.AUTH_REQUIRE_VERIFIED_EMAIL = 'false';
const { pool } = await import('../src/db.js');
try {
  if (realPostgres) assert.equal((await pool.query('SELECT current_database() AS name')).rows[0]?.name, 'propeledu_test');
  const { createApp } = await import('../src/app.js');
  const api = request(createApp());
  const run = randomUUID();
  const auth = (req, account) => req.set('Authorization', 'Bearer ' + account.token);
  async function expect(req, account, status, body) {
    if (body !== undefined) req.send(body);
    const response = await auth(req, account);
    assert.equal(response.status, status, JSON.stringify({ path: req.url, body: response.body }));
    return response.body;
  }
  async function account(label) {
    const email = `care-${label}-${run}@example.com`;
    const a = { email, token: `${email}|care-${label}-${run}` };
    a.id = (await expect(api.get('/api/auth/me'), a, 200)).user.id;
    return a;
  }
  const [guardian, manager, oldTeacher, newTeacher, otherTeacher] =
    await Promise.all(['guardian','manager','old','new','other'].map(account));
  const insert = async (sql, values) => (await pool.query(sql, values)).rows[0];
  const ws = await insert("INSERT INTO care_workspaces(name,kind) VALUES($1,'center') RETURNING *", ['Roles test ' + run]);
  const otherWs = await insert("INSERT INTO care_workspaces(name,kind) VALUES($1,'center') RETURNING *", ['Other centre ' + run]);
  for (const [who, role, room] of [
    [manager,'manager',ws], [oldTeacher,'teacher',ws],
    [newTeacher,'teacher',ws], [otherTeacher,'teacher',otherWs],
  ]) await pool.query('INSERT INTO care_members(workspace_id,user_id,role) VALUES($1,$2,$3)', [room.id, who.id, role]);
  const child = await expect(api.post('/api/student-profiles'), guardian, 201, {
    child_name: 'Roles test child', child_age: '5', parent_relation: 'ولي الأمر',
  });
  const id = child.id;
  await pool.query("INSERT INTO care_students(student_id,workspace_id,status,enabled_levels,consent_at) VALUES($1,$2,'active',ARRAY[1],now())", [id,ws.id]);
  await pool.query("INSERT INTO care_entitlements(student_id,allowed_levels,ai_enabled,specialist_enabled,reference,updated_by) VALUES($1,ARRAY[1],true,true,'test only',$2)", [id,manager.id]);
  const c = '/api/care/students/' + id;
  const p = '/api/student-profiles/' + id;
  const manage = (teacher, status='active') => expect(api.put(c + '/manage'), manager, 200, {
    teacher_id: teacher?.id || null, status, birth_date: null, diagnosis: '', iq_note: '', education: '',
  });
  const setTeacher = (teacher, active) => expect(api.post(c + '/teachers'), manager, 200, {teacher_id:teacher.id, active});
  const list = a => expect(api.get('/api/care/workspaces/' + ws.id), a, 200);
  const me = a => expect(api.get('/api/care/me'), a, 200);
  const visible = async (a, expected) => {
    if (realPostgres) assert.equal((await list(a)).students.some(s => s.id === id), expected);
    assert.equal((await me(a)).training_children.some(s => s.id === id), expected);
  };
  await manage(oldTeacher);
  await expect(api.get(c), oldTeacher, 200);
  await visible(oldTeacher, true);
  if (realPostgres) {
    assert.ok(ws.join_code);
    assert.ok(!('join_code' in (await list(oldTeacher)).workspace));
    assert.ok(!('join_code' in (await me(oldTeacher)).workspaces[0]));
    assert.equal((await list(manager)).workspace.join_code, ws.join_code);
  }
  await expect(api.get(c), otherTeacher, 403);
  await expect(api.get('/api/care/workspaces/' + ws.id), otherTeacher, 403);
  await expect(api.post(c + '/teachers'), manager, 400, {teacher_id:otherTeacher.id,active:true});
  await expect(api.post(c + '/notes'), oldTeacher, 201, {text:'Retained family note',visibility:'family',session_date:'2026-12-29'});
  await expect(api.get(p + '/progress'), guardian, 200);
  await pool.query('UPDATE progress SET total_score=42 WHERE student_profile_id=$1', [id]);
  const recording = await expect(api.post(p + '/recordings'), guardian, 201, {
    level:1,exercise_type:'word',target_text:'حصان',success:true,attempts:1,
  });
  const report = await insert("INSERT INTO care_reports(student_id,author_id,snapshot) VALUES($1,$2,$3) RETURNING id", [id,oldTeacher.id,JSON.stringify({marker:'retained report'})]);
  const reportPath = '/api/care/reports/' + report.id;
  await expect(api.get(reportPath), oldTeacher, 200);
  const audio = p + '/recordings/' + recording.id + '/audio';
  await expect(api.get(audio), oldTeacher, 400);
  await expect(api.get(audio + '?format=blob'), oldTeacher, 404); // no audio file in test fixture
  console.log('PASS: current assignment, centre isolation; join-code list checks run with real PostgreSQL');

  await manage(newTeacher);
  // Simulate the old production rows: a historical flag can still be true.
  await pool.query('UPDATE care_student_teachers SET can_view_history=true WHERE student_id=$1 AND teacher_id=$2', [id,oldTeacher.id]);
  await visible(oldTeacher, false);
  await visible(newTeacher, true);
  for (const path of [c,c+'/access',c+'/extras',c+'/profile-lite',p+'/progress',p+'/recordings',audio,audio+'?format=blob',reportPath])
    await expect(api.get(path), oldTeacher, 403);
  await expect(api.post(c+'/notes'), oldTeacher, 403,{text:'denied',visibility:'family',session_date:'2026-12-29'});
  await expect(api.post(c+'/messages'), oldTeacher, 403,{text:'denied'});
  await expect(api.put(p+'/progress'), oldTeacher, 403,{total_score:999});
  await expect(api.post(c+'/reports'), oldTeacher, 403,{});
  for (const a of [guardian, manager, newTeacher]) {
    const detail = await expect(api.get(c), a, 200);
    assert.ok(detail.notes.some(n=>n.text==='Retained family note'));
    assert.equal((await expect(api.get(p+'/progress'), a, 200)).total_score,42);
    assert.ok((await expect(api.get(p+'/recordings'), a, 200)).some(r=>r.id===recording.id));
    assert.equal((await expect(api.get(reportPath), a, 200)).snapshot.marker,'retained report');
  }
  const previous = await insert('SELECT active,unassigned_at FROM care_student_teachers WHERE student_id=$1 AND teacher_id=$2',[id,oldTeacher.id]);
  assert.equal(previous.active,false);
  assert.ok(previous.unassigned_at);
  console.log('PASS: primary transfer revokes every old access, preserves data and assignment history');

  await setTeacher(oldTeacher,true); // deliberately assign a second teacher
  await expect(api.get(c),oldTeacher,200);
  await setTeacher(oldTeacher,false);
  await expect(api.get(c),oldTeacher,403);
  await expect(api.get(c),newTeacher,200);
  await pool.query("UPDATE care_entitlements SET expires_at='2000-01-01'::timestamptz WHERE student_id=$1",[id]);
  await visible(newTeacher,false);
  await expect(api.get(c),newTeacher,403);
  await expect(api.get(p+'/recordings'),newTeacher,403);
  await expect(api.get(reportPath),guardian,200);
  await expect(api.get(reportPath),manager,200);
  await pool.query('UPDATE care_entitlements SET expires_at=NULL,specialist_enabled=false WHERE student_id=$1',[id]);
  await expect(api.get(c),newTeacher,403);
  await expect(api.get(c+'/access'),newTeacher,403);
  await pool.query('UPDATE care_entitlements SET specialist_enabled=true WHERE student_id=$1',[id]);
  await expect(api.get(c),newTeacher,200);
  await pool.query('UPDATE care_student_teachers SET workspace_id=$3 WHERE student_id=$1 AND teacher_id=$2',[id,newTeacher.id,otherWs.id]);
  await visible(newTeacher,false);
  await expect(api.get(c),newTeacher,403);
  await expect(api.get(p+'/progress'),newTeacher,403);
  await pool.query('UPDATE care_student_teachers SET workspace_id=$3 WHERE student_id=$1 AND teacher_id=$2',[id,newTeacher.id,ws.id]);
  await pool.query('UPDATE care_members SET active=false WHERE workspace_id=$1 AND user_id=$2',[ws.id,newTeacher.id]);
  await expect(api.get(c),newTeacher,403);
  await expect(api.get(reportPath),newTeacher,403);
  await pool.query('UPDATE care_members SET active=true WHERE workspace_id=$1 AND user_id=$2',[ws.id,newTeacher.id]);
  await expect(api.put(c+'/guardian-status'),guardian,200,{status:'archived'});
  await expect(api.get(c),newTeacher,403);
  await expect(api.get(p+'/progress'),newTeacher,403);
  await expect(api.get(reportPath),manager,200);
  await expect(api.get(reportPath),guardian,200);
  await expect(api.put(c+'/guardian-status'),guardian,200,{status:'active'});
  await expect(api.get(c),newTeacher,403);
  console.log('PASS: explicit unassignment, expiry, entitlement, membership and archive');
  console.log(realPostgres ? 'ALL CARE PERMISSION POSTGRES API CHECKS PASSED' : 'CARE PERMISSION IN-MEMORY API CHECKS PASSED (PostgreSQL list/join-code checks pending)');
} finally { await pool.end(); }
