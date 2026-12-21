process.env.CARE_ACCESS_ENFORCED = 'false';

import request from 'supertest';

const { createApp } = await import('../src/app.js');

const app = createApp();

const parentToken = 'parent1@example.com|uid-parent1';
const adminToken = 'admin@example.com|uid-admin';
let failures = 0;
function ok(cond, label) {
  if (cond) console.log(`  PASS  ${label}`);
  else {
    failures++;
    console.log(`  FAIL  ${label}`);
  }
}

async function main() {
  console.log('== health ==');
  {
    const res = await request(app).get('/health');
    ok(res.status === 200 && res.body.status === 'ok', 'GET /health -> 200');
  }

  console.log('== auth ==');
  {
    const res = await request(app).get('/api/auth/me');
    ok(res.status === 401, 'GET /api/auth/me without token -> 401');
  }
  {
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${parentToken}`);
    ok(res.status === 200 && res.body.user.email === 'parent1@example.com', 'GET /api/auth/me with token -> 200 + user');
    ok(Array.isArray(res.body.studentProfiles) && res.body.studentProfiles.length === 0, 'new user has no profiles yet');
  }

  console.log('== student profiles CRUD ==');
  let profileId;
  {
    const res = await request(app)
      .post('/api/student-profiles')
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ child_name: 'سارة', child_age: '4', parent_relation: 'ولي الأمر', goals: ['نطق أوضح'] });
    ok(res.status === 201 && res.body.child_name === 'سارة', 'POST /api/student-profiles -> 201');
    profileId = res.body.id;
  }
  {
    const res = await request(app).get('/api/student-profiles').set('Authorization', `Bearer ${parentToken}`);
    ok(res.status === 200 && res.body.length === 1, 'GET /api/student-profiles -> lists own profile');
  }
  {
    // A different user must not be able to read someone else's profile.
    const res = await request(app)
      .get(`/api/student-profiles/${profileId}`)
      .set('Authorization', 'Bearer stranger@example.com|uid-stranger');
    ok(res.status === 403, 'GET another user\'s profile -> 403 forbidden');
  }
  {
    const res = await request(app)
      .put(`/api/student-profiles/${profileId}`)
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ onboarding_completed: true });
    ok(res.status === 200 && res.body.onboarding_completed === true, 'PUT /api/student-profiles/:id updates a field');
    ok(res.body.child_name === 'سارة', 'PUT partial update preserves other fields');
  }

  console.log('== progress ==');
  {
    const res = await request(app)
      .get(`/api/student-profiles/${profileId}/progress`)
      .set('Authorization', `Bearer ${parentToken}`);
    ok(
      res.status === 200 &&
      res.body.current_level === 0 &&
      res.body.level0_progress &&
      Object.keys(res.body.level0_progress).length === 0,
      'GET progress -> auto-created default row'
    );
  }
  {
    const res = await request(app)
      .put(`/api/student-profiles/${profileId}/progress`)
      .set('Authorization', `Bearer ${parentToken}`)
      .send({
        level0_progress: {
          completed_letters: [0, 1],
          completed_count: 2,
          total_letters: 28,
          completed: false
        }
      });

    ok(
      res.status === 200 &&
      Array.isArray(res.body.level0_progress?.completed_letters) &&
      res.body.level0_progress.completed_letters.length === 2 &&
      res.body.level0_progress.completed_count === 2,
      'PUT progress saves level0 progress'
    );
  }
  {
    const res = await request(app)
      .put(`/api/student-profiles/${profileId}/progress`)
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ total_score: 50, current_level: 2, badges: ['bronze'], language_preference: 'ar' });
    ok(res.status === 200 && res.body.total_score === 50 && res.body.current_level === 2, 'PUT progress updates score/level');
  }

  console.log('== recordings ==');
  {
    const res = await request(app)
      .post(`/api/student-profiles/${profileId}/recordings`)
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ level: 1, exercise_type: 'word', target_text: 'تفاحة', success: true, attempts: 2 });
    ok(res.status === 201 && res.body.target_text === 'تفاحة', 'POST recording -> 201');
  }
  {
    const res = await request(app)
      .get(`/api/student-profiles/${profileId}/recordings`)
      .set('Authorization', `Bearer ${parentToken}`);
    ok(res.status === 200 && res.body.length === 1, 'GET recordings -> lists the recording');
  }
  {
    // invalid payload should be rejected with 400, not crash
    const res = await request(app)
      .post(`/api/student-profiles/${profileId}/recordings`)
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ level: 99, exercise_type: 'not-a-type', target_text: '' });
    ok(res.status === 400, 'POST recording with invalid payload -> 400');
  }

  console.log('== admin ==');
  {
    const res = await request(app).get('/api/admin/clients').set('Authorization', `Bearer ${parentToken}`);
    ok(res.status === 403, 'non-admin GET /api/admin/clients -> 403');
  }
  {
    const res = await request(app).get('/api/admin/clients').set('Authorization', `Bearer ${adminToken}`);
    ok(res.status === 403, 'plain new admin user is role=user by default (BOOTSTRAP_ADMIN_EMAILS empty) -> 403');
  }

  console.log('== word references (public) ==');
  {
    const res = await request(app).get('/api/word-references');
    ok(res.status === 200 && Array.isArray(res.body), 'GET /api/word-references works without auth');
  }

  console.log('\n' + (failures === 0 ? `ALL PASSED` : `${failures} FAILURE(S)`));
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Test run crashed:', err);
  process.exit(1);
});
