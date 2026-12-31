import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';

const real = process.execArgv.includes('--conditions=postgres-test');
assert.ok(real || process.execArgv.includes('--conditions=test'), 'Run with test conditions only');
if (real) {
  assert.equal(process.env.PROPELEDU_ANALYTICS_API_TEST, '1');
  assert.equal(new URL(process.env.DATABASE_URL).pathname, '/propeledu_test');
}
const { pool } = await import('../src/db.js');
const { analyticsWindow, makeDailySeries } = await import('../src/services/adminAnalytics.js');
try {
  if (real) assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, 'propeledu_test');
  const { createApp } = await import('../src/app.js');
  const api = request(createApp());
  const id = randomUUID();
  const token = email => email + '|analytics-' + email;
  const auth = (req, email) => req.set('Authorization', 'Bearer ' + token(email));
  const testEmail = name => `analytics-${id}-${name}@example.com`;
  const admin = testEmail('admin'), owner = testEmail('parent'), teacher = testEmail('teacher'), manager = testEmail('manager');
  const insert = async (sql, args) => (await pool.query(sql,args)).rows[0];
  const user = async (email, role='user') => insert('INSERT INTO users(email,role,auth_provider_id) VALUES($1,$2,$3) RETURNING id', [email,role,'analytics-'+email]);
  const adminRow = await user(admin,'admin'), parentRow = await user(owner), teacherRow = await user(teacher), managerRow = await user(manager);
  const overview = async (days=7) => {
    const res = await auth(api.get('/api/admin/overview?days='+days), admin);
    assert.equal(res.status,200,JSON.stringify(res.body));
    assert.match(res.headers['cache-control'], /no-store/);
    return res.body;
  };
  const initial = await overview();
  for (const path of ['/api/admin/overview','/api/admin/overview/accounts/'+parentRow.id+'/children','/api/admin/overview/accounts/'+parentRow.id+'/children/'+randomUUID()+'/recordings']) {
    assert.equal((await api.get(path)).status,401);
    for (const who of [owner,teacher,manager]) assert.equal((await auth(api.get(path),who)).status,403);
  }
  assert.equal((await auth(api.get('/api/admin/overview?days=8'),admin)).status,400);
  assert.equal((await api.post('/api/admin/overview/accounts').send({})).status,401);
  for (const who of [owner,teacher,manager]) assert.equal((await auth(api.post('/api/admin/overview/accounts').send({}),who)).status,403);
  assert.equal((await auth(api.post('/api/admin/overview/accounts').send({limit:100000}),admin)).status,400);
  assert.equal((await auth(api.post('/api/admin/overview/accounts').send({page:0}),admin)).status,400);
  assert.equal((await auth(api.get('/api/admin/overview/accounts/not-a-uuid/children'),admin)).status,400);

  const child = async name => insert("INSERT INTO student_profiles(user_id,child_name,child_age,parent_relation) VALUES($1,$2,'5','ولي الأمر') RETURNING id",[parentRow.id,name]);
  const a=await child('Analytics Alpha'), b=await child('Analytics Beta');
  await pool.query('INSERT INTO progress(student_profile_id,current_level,total_score) VALUES($1,1,12),($2,3,30)',[a.id,b.id]);
  await pool.query(`INSERT INTO recordings(student_profile_id,level,exercise_type,target_text,success)
    VALUES($1,1,'word','one',true),($1,1,'word','two',false),($2,3,'word','three',true)`,[a.id,b.id]);
  const old = new Date(Date.now()-100*86400000);
  await pool.query(`INSERT INTO recordings(student_profile_id,level,exercise_type,target_text,success,created_at)
    VALUES($1,1,'word','old',true,$2)`,[a.id,old]);
  const w1=await insert("INSERT INTO care_workspaces(name,kind) VALUES($1,'center') RETURNING id",['Analytics '+id]);
  const w2=await insert("INSERT INTO care_workspaces(name,kind) VALUES($1,'school') RETURNING id",['Analytics school '+id]);
  await pool.query("INSERT INTO care_members(workspace_id,user_id,role) VALUES($1,$3,'teacher'),($2,$3,'teacher'),($1,$4,'manager')",[w1.id,w2.id,teacherRow.id,managerRow.id]);
  // Two memberships must count as one teacher; a deactivated membership isn't an active teacher.
  await pool.query("INSERT INTO care_members(workspace_id,user_id,role,active) VALUES($1,$2,'teacher',false)",[w1.id,parentRow.id]);
  await pool.query("INSERT INTO care_students(student_id,workspace_id,status) VALUES($1,$2,'active')",[a.id,w1.id]);
  const soon=new Date(Date.now()+2*86400000);
  await pool.query(`INSERT INTO care_entitlements(student_id,package_type,ai_enabled,specialist_enabled,expires_at,reference,updated_by)
    VALUES($1,'combined',true,true,$3,'test',$5),($2,'ai',true,false,$4,'test',$5)`,[a.id,b.id,soon,old,adminRow.id]);
  const today=new Date().toISOString().slice(0,10);
  await pool.query("INSERT INTO care_free_animal_usage(account_id,usage_day,action,used) VALUES($1,$2,'evaluation',3),($1,$2,'tts',4)",[parentRow.id,today]);

  const d=await overview();
  assert.equal(d.children.total,initial.children.total+2);
  assert.equal(d.children.owners,initial.children.owners+1);
  assert.equal(d.recordings.total,initial.recordings.total+4);
  assert.equal(d.recordings.in_period,initial.recordings.in_period+3);
  assert.equal(d.recordings.successful_in_period,initial.recordings.successful_in_period+2);
  assert.equal(d.recordings.children_in_period,initial.recordings.children_in_period+2);
  assert.equal(d.recordings.owners_in_period,initial.recordings.owners_in_period+1);
  assert.equal(d.current_levels[3].total,initial.current_levels[3].total+1);
  assert.equal(d.active_staff.teacher,(initial.active_staff.teacher||0)+1);
  assert.equal(d.entitlements.valid,initial.entitlements.valid+1);
  assert.equal(d.entitlements.expired,initial.entitlements.expired+1);
  assert.equal(d.entitlements.expiring_soon,initial.entitlements.expiring_soon+1);
  assert.equal(d.free_quota_used.evaluation,(initial.free_quota_used.evaluation||0)+3);
  assert.equal(d.free_quota_used.tts,(initial.free_quota_used.tts||0)+4);
  assert.equal(d.activity.length,7);
  assert.equal(d.activity.reduce((sum,v)=>sum+v.recordings,0),d.recordings.in_period);
  assert.equal((await overview(90)).activity.length,90);
  assert.equal(d.coverage.full_ai_requests,false);
  assert.ok(!JSON.stringify(d).includes(owner));
  console.log('PASS: exact database aggregates, deduplicated staff/owners, UTC periods, scoped quota and expiry');

  const query = async path => {const res=await auth(api.get(path),admin);assert.equal(res.status,200,JSON.stringify(res.body));return res.body;};
  const accountQuery = async body => {const res=await auth(api.post('/api/admin/overview/accounts').send(body),admin); assert.equal(res.status,200,JSON.stringify(res.body));return res.body;};
  const accounts=await accountQuery({search:owner.toUpperCase()});
  assert.equal(accounts.total,1); assert.equal(accounts.accounts[0].children,2);
  assert.equal(accounts.accounts[0].points,42); assert.equal(accounts.accounts[0].recordings,4);
  assert.equal(accounts.accounts[0].successful,3);
  assert.ok(!JSON.stringify(accounts).includes('Analytics Alpha'));
  for (const who of [teacher,manager]) assert.equal((await auth(api.post('/api/admin/overview/accounts').send({}),who)).status,403);
  const pages = await accountQuery({limit:1,search:id});
  const next = await accountQuery({limit:1,page:2,search:id});
  assert.equal(pages.total,4);assert.equal(next.total,4);assert.notEqual(next.accounts[0].id,pages.accounts[0].id);
  const children=await query('/api/admin/overview/accounts/'+parentRow.id+'/children');
  assert.equal(children.total,2);assert.equal(children.children.find(c=>c.id===a.id).recordings,3);
  assert.equal(children.children.find(c=>c.id===b.id).current_level,3);
  const records=await query('/api/admin/overview/accounts/'+parentRow.id+'/children/'+a.id+'/recordings');
  assert.equal(records.recordings.length,3);
  assert.ok(!JSON.stringify(records).includes('audio_file_url'));
  assert.ok(!JSON.stringify(records).includes('ai_feedback'));
  const wrong=await query('/api/admin/overview/accounts/'+teacherRow.id+'/children/'+a.id+'/recordings');
  assert.equal(wrong.recordings.length,0);
  console.log('PASS: account pagination and per-child detail without raw audio, feedback or unrelated records');

  // Demonstrate exact aggregates exceed the legacy 500/1000 row limits, without fetching raw rows.
  for (let i=0;i<6;i++) {
    const data=Array.from({length:100},(_,j)=>[testEmail('scale-'+(i*100+j)),'analytics-scale-'+id+'-'+(i*100+j)]);
    const params=data.flat(), values=data.map((_,j)=>`($${j*2+1},$${j*2+2})`).join(',');
    await pool.query('INSERT INTO users(email,auth_provider_id) VALUES'+values,params);
  }
  const beforeScale=await overview();
  for(let i=0;i<11;i++) {
    const values=Array.from({length:100},()=> "($1,1,'word','scale',true)").join(',');
    await pool.query('INSERT INTO recordings(student_profile_id,level,exercise_type,target_text,success) VALUES'+values,[a.id]);
  }
  const afterScale=await overview();
  assert.equal(afterScale.accounts.total,d.accounts.total+600);
  assert.equal(afterScale.recordings.total,beforeScale.recordings.total+1100);
  assert.ok(afterScale.accounts.total>500 && afterScale.recordings.total>1000);
  console.log('PASS: counts remain exact above 500 accounts and 1000 recordings');
  const window=analyticsWindow(7,new Date('2026-12-31T00:01:00Z'));
  const series=makeDailySeries(window,[{day:'2026-12-31',total:3}],[],[]);
  assert.equal(series[0].date,'2026-12-25');assert.equal(series[6].users,3);
  assert.equal(series[0].users,0);
  console.log('ALL ADMIN ANALYTICS API CHECKS PASSED');
} finally { await pool.end(); }
