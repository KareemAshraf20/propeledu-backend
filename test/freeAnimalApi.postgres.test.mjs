import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import request from 'supertest';

// This file is intentionally not part of "npm test" (in-memory shim).
// Launch only through test/run-postgres.mjs with its isolated real database.
assert.equal(process.env.PROPELEDU_FREE_API_TEST, '1', 'Run npm run test:postgres instead');
assert.ok(process.execArgv.includes('--conditions=postgres-test'), 'Postgres-test condition required');
assert.equal(process.env.CARE_ACCESS_ENFORCED, 'true');
assert.equal(process.env.CARE_FREE_ACCESS_ENABLED, 'true');
assert.equal(process.env.CARE_FREE_DAILY_EVALUATIONS, '2');
assert.equal(process.env.CARE_FREE_DAILY_TTS_REQUESTS, '2');

const dbUrl = new URL(process.env.DATABASE_URL);
assert.equal(dbUrl.pathname, '/propeledu_test', 'Refusing to test a non-test database');

// Defence in depth: these tests must not incur provider costs. All AI/upload
// requests are expected to be rejected before provider execution. If a guard
// regresses, deny external TCP connections within this test process.
// Loopback is needed by supertest; PostgreSQL may also be on a remote host.
const dbHost = dbUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase();
const dbPort = Number(dbUrl.port || 5432);
const loopback = new Set(['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1']);
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const normalized = Array.isArray(args[0]) ? args[0] : args;
  const first = normalized[0];
  const options = first && typeof first === 'object'
    ? first
    : typeof first === 'number' || (typeof first === 'string' && /^\d+$/.test(first))
      ? { port: Number(first), host: typeof normalized[1] === 'string' ? normalized[1] : undefined }
      : { path: first };
  const host = String(options.host || 'localhost').replace(/^\[|\]$/g, '').toLowerCase();
  const port = Number(options.port);
  if (options.path || !(loopback.has(host) || (host === dbHost && port === dbPort))) {
    throw new Error(`External connection blocked during free-animal API tests: ${host}:${port}`);
  }
  return originalConnect.apply(this, args);
};

const originalFetch = globalThis.fetch;
if (typeof originalFetch === 'function') {
  globalThis.fetch = function (input, init) {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!loopback.has(host)) throw new Error('External fetch blocked during free-animal API tests');
    return originalFetch.call(this, input, init);
  };
}

let pool;
try {
  ({ pool } = await import('../src/db.js'));
  const identity = await pool.query('SELECT current_database() AS name');
  assert.equal(identity.rows[0]?.name, 'propeledu_test', 'Actual pool database is not propeledu_test');

  const { createApp } = await import('../src/app.js');
  const { config } = await import('../src/config.js');
  const { consumeFreeQuota } = await import('../src/services/freeAnimalQuota.js');
  const app = createApp();
  const api = request(app);

  // Dedicated users so the preceding legacy suite can stay unchanged.
  const runId = randomUUID();
  const parent = { token: `free-${runId}@example.com|uid-free-${runId}` };
  const other = { token: `other-${runId}@example.com|uid-other-${runId}` };
  const teacher = { token: `teacher-${runId}@example.com|uid-teacher-${runId}` };
  const ALL_LEVELS = Array.from({ length: 11 }, (_, i) => i);
  const word = 'حصان';
  const secondWord = 'قطة';
  const paidWord = 'تفاحة';
  const audio = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]); // inert fixture, never decoded
  let passed = 0;

  function auth(req, account, studentId) {
    req.set('Authorization', `Bearer ${account.token}`);
    if (studentId) req.set('x-student-profile-id', studentId);
    return req;
  }

  async function expectStatus(req, status, label) {
    const res = await req;
    assert.equal(res.status, status, `${label}: expected ${status}, got ${res.status}; ${JSON.stringify(res.body).slice(0, 350)}`);
    return res;
  }

  async function step(label, fn) {
    await fn();
    passed++;
    console.log(`  PASS  ${label}`);
  }

  async function login(account) {
    const res = await expectStatus(auth(api.get('/api/auth/me'), account), 200, 'login');
    account.id = res.body.user.id;
    assert.ok(account.id, 'missing user id');
  }

  async function createChild(account, name) {
    const res = await expectStatus(auth(api.post('/api/student-profiles'), account).send({
      child_name: name, child_age: '4', parent_relation: 'ولي الأمر',
    }), 201, 'create child');
    assert.ok(res.body.id);
    return res.body.id;
  }

  async function access(account, studentId, expected = 200) {
    const res = await expectStatus(auth(api.get(`/api/care/students/${studentId}/access`), account), expected, 'child access');
    return res.body;
  }

  function putProgress(account, id, data) {
    return auth(api.put(`/api/student-profiles/${id}/progress`), account).send(data);
  }

  async function getProgress(account, id) {
    return (await expectStatus(auth(api.get(`/api/student-profiles/${id}/progress`), account), 200, 'read progress')).body;
  }

  function record(account, id, overrides = {}) {
    return auth(api.post(`/api/student-profiles/${id}/recordings`), account).send({
      level: 1, exercise_type: 'word', target_text: word, success: true, attempts: 1, ...overrides,
    });
  }

  function ai(account, id, path, body) {
    return auth(api.post(`/api/ai/${path}`), account, id).send(body);
  }

  function evaluate(account, id, target, extra = {}) {
    return auth(api.post('/api/ai/evaluate-speech'), account, id)
      .field('targetText', target)
      .field('language', extra.language ?? 'ar')
      .field('semanticMode', extra.semanticMode ?? 'false')
      .attach('audio', audio, { filename: 'test.webm', contentType: 'audio/webm' });
  }

  function upload(account, id, target) {
    return auth(api.post(`/api/student-profiles/${id}/recordings/audio`), account)
      .field('level', '1')
      .field('targetText', target)
      .attach('audio', audio, { filename: 'test.webm', contentType: 'audio/webm' });
  }

  async function setEntitlement(id, levels, { expired = false, specialist = false } = {}) {
    // Test fixture only: this is not a simulated Paymob success callback.
    await pool.query(
      `INSERT INTO care_entitlements
       (student_id, package_type, session_credits_total, allowed_levels,
        ai_enabled, specialist_enabled, expires_at, reference, updated_by)
       VALUES ($1,$2,0,$3,true,$4,now() + ($5::integer * interval '1 day'),$6,$7)
       ON CONFLICT(student_id) DO UPDATE SET
         package_type=EXCLUDED.package_type,
         allowed_levels=EXCLUDED.allowed_levels,
         ai_enabled=EXCLUDED.ai_enabled,
         specialist_enabled=EXCLUDED.specialist_enabled,
         expires_at=EXCLUDED.expires_at,
         updated_by=EXCLUDED.updated_by,
         reference=EXCLUDED.reference`,
      [id, specialist ? 'combined' : 'ai', levels, specialist, expired ? -1 : 30, 'postgres test fixture', parent.id],
    );
  }

  async function used(account, action) {
    const { rows } = await pool.query(
      `SELECT used FROM care_free_animal_usage
       WHERE account_id=$1 AND action=$2 AND usage_day=(now() AT TIME ZONE 'UTC')::date`,
      [String(account.id), action],
    );
    return Number(rows[0]?.used || 0);
  }

  async function exhaust(account, action) {
    assert.equal(await consumeFreeQuota(account.id, action, pool), true);
    assert.equal(await consumeFreeQuota(account.id, action, pool), true);
    assert.equal(await consumeFreeQuota(account.id, action, pool), false);
    assert.equal(await used(account, action), 2);
  }

  function assertFree(body) {
    assert.equal(body.enforced, true);
    assert.equal(body.access_mode, 'individual_free');
    assert.deepEqual(body.allowed_levels, []);
    assert.deepEqual(body.partial_levels, [1]);
    assert.deepEqual(body.free_groups, ['level1.animals']);
    assert.equal(body.ai_enabled, false);
    assert.equal(body.free_animal_ai_enabled, true);
  }

  let child1, child2, otherChild;
  await step('new guardian and two children start free; another account is isolated', async () => {
    await login(parent);
    await login(other);
    await login(teacher);
    child1 = await createChild(parent, 'Free child 1');
    child2 = await createChild(parent, 'Free child 2');
    otherChild = await createChild(other, 'Other child');
    assertFree(await access(parent, child1));
    assertFree(await access(parent, child2));
    assertFree(await access(other, otherChild));
    await access(other, child1, 403);
    await expectStatus(auth(api.get(`/api/student-profiles/${child1}/progress`), other), 403, 'foreign progress');
  });

  await step('free animal progress saves and deduplicates; forged scores and paid activity fail', async () => {
    let saved = await expectStatus(putProgress(parent, child1, {
      level1_progress: { completed_words: [word, word], total_words_learned: 99 },
      language_preference: 'ar',
    }), 200, 'save permitted word');
    assert.deepEqual(saved.body.level1_progress.completed_words, [word]);
    assert.equal(saved.body.level1_progress.total_words_learned, 1);
    await expectStatus(putProgress(parent, child1, {
      level1_progress: { completed_words: [word, paidWord] },
    }), 403, 'paid-group word');
    await expectStatus(putProgress(parent, child1, { level0_progress: { completed_letters: [0] } }), 403, 'level0');
    await expectStatus(putProgress(parent, child1, { level2_progress: { completed: true } }), 403, 'level2');
    await expectStatus(auth(api.post(`/api/student-profiles/${child1}/colors-result`), parent).send({ score: 100 }), 403, 'paid game result endpoint');
    await expectStatus(putProgress(parent, child1, { current_level: 2, total_score: 10000 }), 403, 'fake score/level');
    await expectStatus(putProgress(parent, child1, {
      level1_progress: { completed_words: [word], food_game: true },
    }), 403, 'fake game result');
    const latest = await getProgress(parent, child1);
    assert.deepEqual(latest.level1_progress.completed_words, [word]);
    assert.equal(latest.current_level, 0);
  });

  await step('invalid recordings are blocked before quota; parent cannot grant a package', async () => {
    await expectStatus(record(parent, child1, { level: 2 }), 403, 'locked level recording');
    await expectStatus(record(parent, child1, { target_text: paidWord }), 403, 'locked group recording');
    await expectStatus(record(parent, child1, { exercise_type: 'sentence' }), 403, 'non-word recording');
    await expectStatus(record(parent, child1, {
      audio_file_url: 'https://example.com/private.webm',
    }), 403, 'foreign audio URL');
    assert.equal(await used(parent, 'recording'), 0);
    await expectStatus(auth(api.put(`/api/care/students/${child1}/package`), parent).send({
      package_type: 'ai', session_credits_total: 0, allowed_levels: ALL_LEVELS,
      ai_enabled: true, specialist_enabled: false, expires_at: null, reference: 'unauthorized',
    }), 403, 'guardian self-upgrade');
  });

  await step('stored foreign recording reference cannot be signed for this child', async () => {
    const bucket = config.gcsBucketName || 'fixture-bucket';
    const foreign = `https://storage.googleapis.com/${bucket}/recordings/${child2}/fixture.webm`;
    const { rows } = await pool.query(
      `INSERT INTO recordings
       (student_profile_id,level,exercise_type,target_text,audio_file_url,ai_feedback,attempts,success)
       VALUES ($1,1,'word',$2,$3,$4,1,true) RETURNING id`,
      [child1, word, foreign, JSON.stringify({})],
    );
    await expectStatus(auth(api.get(`/api/student-profiles/${child1}/recordings/${rows[0].id}/audio`), parent), 403, 'cross-child reference');
    await expectStatus(auth(api.get(`/api/student-profiles/${child1}/recordings/${rows[0].id}/audio?format=blob`), parent), 403, 'cross-child binary playback');
    await expectStatus(auth(api.get(`/api/student-profiles/${child1}/recordings/${rows[0].id}/audio?format=blob`), other), 403, 'foreign account binary playback');
  });

  await step('real PostgreSQL quota is atomic across simultaneous requests and two children', async () => {
    const results = await Promise.all([
      record(parent, child1), record(parent, child2), record(parent, child1),
      record(parent, child2), record(parent, child1),
    ]);
    assert.deepEqual(results.map(r => r.status).sort((a, b) => a - b), [201, 201, 429, 429, 429],
      `unexpected recording statuses: ${results.map(r => r.status)}`);
    assert.equal(await used(parent, 'recording'), 2);
    await expectStatus(record(other, otherChild), 201, 'independent account quota');
    assert.equal(await used(other, 'recording'), 1);
  });

  await step('free AI blocks general chat, missing header, wrong child, and arbitrary TTS text', async () => {
    await expectStatus(ai(parent, child1, 'chat', { message: 'hello' }), 403, 'general chat');
    await expectStatus(ai(parent, child1, 'invoke-llm', { prompt: 'hello' }), 403, 'general LLM');
    await expectStatus(ai(parent, null, 'text-to-speech-openai', { text: word }), 403, 'missing active student');
    await expectStatus(ai(parent, 'invalid-id', 'text-to-speech-openai', { text: word }), 400, 'invalid active student');
    await expectStatus(ai(parent, otherChild, 'text-to-speech-openai', { text: word }), 403, 'foreign child');
    await expectStatus(ai(parent, child1, 'text-to-speech-openai', { text: paidWord, language: 'ar' }), 403, 'paid TTS text');
    await expectStatus(ai(parent, child1, 'play-word', { text: paidWord, language: 'ar' }), 403, 'paid play-word text');
    assert.equal(await used(parent, 'tts'), 0);
  });

  await step('free robot greeting requires the right child and a fixed page, never caller text', async () => {
    const path = 'text-to-speech-openai';
    await expectStatus(ai(parent, otherChild, path, { greetingPage: 'home' }), 403, 'foreign greeting child');
    await expectStatus(ai(parent, null, path, { greetingPage: 'home' }), 403, 'missing greeting child');
    await expectStatus(ai(parent, child1, path, { greetingPage: 'level2' }), 400, 'unsupported greeting page');
    await expectStatus(ai(parent, child1, path, { greetingPage: 'home', text: 'arbitrary text' }), 400, 'caller text');
    await expectStatus(ai(parent, child1, path, { greetingPage: 'home', childName: 'fake name' }), 400, 'caller name');
    await expectStatus(ai(parent, child1, path, { greetingPage: 'home', language: 'en' }), 400, 'non-Arabic greeting');
    assert.equal(await used(parent, 'tts'), 0);
  });

  await step('valid scoped TTS requests reach the shared quota gate, without calling a provider', async () => {
    await exhaust(parent, 'tts');
    await expectStatus(ai(parent, child1, 'text-to-speech-openai', { text: word, language: 'ar' }), 429, 'valid animal TTS at cap');
    await expectStatus(ai(parent, child2, 'play-word', { text: secondWord, language: 'ar' }), 429, 'second child/play-word at shared cap');
    for (const text of [`أين ${word}؟`, `أحسنت! هذا ${secondWord}`, `الإجابة الصحيحة هي ${word}`, 'أهلاً! أنا رائد. هيا نتعلم معًا!']) {
      await expectStatus(ai(parent, child1, 'text-to-speech-openai', { text, language: 'ar' }), 429, 'valid quiz phrase at shared cap');
    }
    await expectStatus(ai(parent, child1, 'text-to-speech-openai', { text: `أين ${paidWord}؟`, language: 'ar' }), 403, 'paid quiz phrase');
    for (const greetingPage of ['home', 'levels', 'level1', 'dashboard', 'progress']) {
      await expectStatus(ai(parent, child1, 'text-to-speech-openai', { greetingPage, language: 'ar' }), 429, 'valid greeting at shared cap');
    }
    assert.equal(await used(parent, 'tts'), 2);
  });

  await step('multipart evaluation rejects locked words and semantic mode; valid animal hits quota', async () => {
    await expectStatus(evaluate(parent, child1, paidWord), 403, 'paid evaluation word');
    await expectStatus(evaluate(parent, child1, word, { semanticMode: 'true' }), 403, 'semantic mode');
    await expectStatus(evaluate(parent, child1, word, { language: 'en' }), 403, 'non-Arabic language');
    assert.equal(await used(parent, 'evaluation'), 0);
    await exhaust(parent, 'evaluation');
    await expectStatus(evaluate(parent, child2, word), 429, 'valid animal evaluation at shared cap');
    assert.equal(await used(parent, 'evaluation'), 2);
  });

  await step('recording upload validates target and quota before calling storage', async () => {
    await expectStatus(upload(parent, child1, paidWord), 403, 'paid upload word');
    assert.equal(await used(parent, 'upload'), 0);
    await exhaust(parent, 'upload');
    await expectStatus(upload(parent, child2, word), 429, 'valid animal upload at shared cap');
    assert.equal(await used(parent, 'upload'), 2);
  });

  await step('paid entitlement opens all 11 levels immediately without the free recording cap', async () => {
    await setEntitlement(child1, ALL_LEVELS);
    const paid = await access(parent, child1);
    assert.equal(paid.access_mode, 'individual_paid');
    assert.deepEqual(paid.allowed_levels, ALL_LEVELS);
    assert.deepEqual(paid.free_groups, []);
    assert.equal(paid.ai_enabled, true);
    await expectStatus(putProgress(parent, child1, {
      current_level: 10,
      level10_progress: { completed: true },
      level1_progress: { completed_words: [word, paidWord], total_words_learned: 2, paid_history: true },
    }), 200, 'paid level10 and paid group');
    await expectStatus(record(parent, child1, { target_text: paidWord }), 201, 'paid recording after free cap');
    assert.equal(await used(parent, 'recording'), 2);
  });

  await step('restricted paid entitlement is not expanded to all levels', async () => {
    await setEntitlement(child1, [1, 3]);
    const restricted = await access(parent, child1);
    assert.equal(restricted.access_mode, 'individual_paid');
    assert.deepEqual(restricted.allowed_levels, [1, 3]);
    await expectStatus(putProgress(parent, child1, { current_level: 4 }), 403, 'outside restricted package');
  });

  await step('expiration returns to free but preserves past paid words and Level 10 progress', async () => {
    await setEntitlement(child1, ALL_LEVELS, { expired: true });
    assertFree(await access(parent, child1));
    const saved = await expectStatus(putProgress(parent, child1, {
      level1_progress: { completed_words: [word, secondWord] },
    }), 200, 'free word after expiry');
    assert.deepEqual(saved.body.level1_progress.completed_words, [word, paidWord, secondWord]);
    assert.equal(saved.body.level1_progress.paid_history, true);
    assert.deepEqual(saved.body.level10_progress, { completed: true });
    assert.equal(saved.body.current_level, 10);
    await expectStatus(record(parent, child1, { target_text: paidWord }), 403, 'historical paid word not trainable');
  });

  await step('linked centre uses only manually enabled levels and unassigned teacher is denied', async () => {
    const created = await pool.query(
      "INSERT INTO care_workspaces(name,kind) VALUES($1,'center') RETURNING id",
      [`Test centre ${runId}`],
    );
    const workspaceId = created.rows[0].id;
    await pool.query(
      "INSERT INTO care_students(student_id,workspace_id,status,consent_at,enabled_levels) VALUES($1,$2,'active',now(),$3)",
      [child2, workspaceId, [0, 1]],
    );
    await setEntitlement(child2, ALL_LEVELS, { specialist: true });
    const linked = await access(parent, child2);
    assert.equal(linked.access_mode, 'workspace_or_legacy');
    assert.deepEqual(linked.allowed_levels, [0, 1]);
    assert.deepEqual(linked.free_groups, []);
    await expectStatus(putProgress(parent, child2, { current_level: 2 }), 403, 'centre locked level');
    await pool.query(
      "INSERT INTO care_members(workspace_id,user_id,role,active) VALUES($1,$2,'teacher',true)",
      [workspaceId, teacher.id],
    );
    await access(teacher, child2, 403);
    await pool.query(
      `INSERT INTO care_student_teachers(student_id,workspace_id,teacher_id,active,can_view_history,assigned_by,assigned_at)
       VALUES($1,$2,$3,true,true,$4,now())`,
      [child2, workspaceId, teacher.id, parent.id],
    );
    const delegated = await access(teacher, child2);
    assert.equal(delegated.delegated, true);
    assert.deepEqual(delegated.allowed_levels, [0, 1]);
    assert.deepEqual(delegated.free_groups, []);
  });

  await step('pending and archived centre links never fall back to the individual free tier', async () => {
    for (const status of ['pending', 'archived']) {
      await pool.query('UPDATE care_students SET status=$2 WHERE student_id=$1', [child2, status]);
      const linked = await access(parent, child2);
      assert.equal(linked.status, status);
      assert.equal(linked.access_mode, 'workspace_or_legacy');
      assert.deepEqual(linked.allowed_levels, []);
      assert.deepEqual(linked.free_groups, []);
      await expectStatus(putProgress(parent, child2, { level1_progress: { completed_words: [word] } }), 403, `blocked ${status} write`);
    }
  });

  await step('free quiz answers save best-score improvements, never grant paid access or duplicate points', async () => {
    const child = await createChild(other, 'Quiz test');
    const words = ['حصان', 'ماعز', 'بقرة', 'خروف', 'حمار', 'دجاجة', 'كتكوت', 'قطة', 'كلب'];
    const answers = correct => words.map((target, i) => ({
      target,
      selected: i < correct ? target : words[(i + 1) % words.length],
    }));
    const submit = (account, id, body) => auth(api.post(`/api/student-profiles/${id}/animal-quiz-result`), account).send(body);
    const perfect = { group: 'farm', answers: answers(9) };
    await expectStatus(submit(parent, child, perfect), 403, 'foreign child');
    await expectStatus(submit(parent, child2, perfect), 403, 'linked child');
    await expectStatus(submit(other, child, { ...perfect, total_score: 900 }), 400, 'client score injection');
    await expectStatus(submit(other, child, { group: 'farm', answers: answers(9).slice(1) }), 400, 'incomplete quiz');
    await expectStatus(submit(other, child, { group: 'farm', answers: [...answers(9).slice(1), answers(9)[1]] }), 400, 'duplicate question');
    await expectStatus(submit(other, child, { group: 'farm', answers: [{ target: 'تفاحة', selected: 'تفاحة' }, ...answers(9).slice(1)] }), 400, 'locked word');
    const baseline = Number((await getProgress(other, child)).total_score);
    const first = await expectStatus(submit(other, child, { group: 'farm', answers: answers(5) }), 200, 'first quiz');
    assert.equal(first.body.awarded_points, 50);
    const parallel = await Promise.all([submit(other, child, perfect), submit(other, child, perfect)]);
    assert.deepEqual(parallel.map(r => r.status), [200, 200]);
    assert.deepEqual(parallel.map(r => r.body.awarded_points).sort((a,b) => a-b), [0,40]);
    const replay = await expectStatus(submit(other, child, perfect), 200, 'replay');
    assert.equal(replay.body.awarded_points, 0);
    await expectStatus(putProgress(other, child, { level1_progress: { completed_words: [word] } }), 200, 'word after quiz');
    const progress = await getProgress(other, child);
    assert.equal(Number(progress.total_score), baseline + 90);
    assert.equal(progress.level1_progress.animal_quizzes.farm.best_score, 90);
    assert.equal(progress.level1_progress.animal_quizzes.farm.correct_answers, 9);
    assert.ok(progress.level1_progress.completed_words.includes(word));
    await expectStatus(putProgress(other, child, { total_score: baseline + 900 }), 403, 'forged total');
    const stillFree = await access(other, child);
    assert.equal(stillFree.access_mode, 'individual_free');
    assert.deepEqual(stillFree.allowed_levels, []);
  });

  await step('trusted free speech evaluations save practice and award once atomically', async () => {
    // Exercise the same internal service used by /evaluate-speech, without
    // external provider requests or a client-controlled scoring endpoint.
    const { saveFreeAnimalEvaluation } = await import('../src/services/freeAnimalSpeechProgress.js');
    const who = { id: other.id, role: 'user' };
    const result = (target, ok) => ({
      success: true, score: ok ? 100 : 50, isGood: ok, targetText: target,
      evaluation_kind: 'speech_recognition_match', recognition: { target_text: target, matched: ok },
    });
    const base = Number((await getProgress(other, otherChild)).total_score);
    const failed = await saveFreeAnimalEvaluation(who, otherChild, word, result(word, false));
    assert.equal(failed.awarded_points, 0);
    const concurrent = await Promise.all([
      saveFreeAnimalEvaluation(who, otherChild, word, result(word, true)),
      saveFreeAnimalEvaluation(who, otherChild, word, result(word, true)),
    ]);
    assert.deepEqual(concurrent.map(r => r.awarded_points).sort((a,b) => a-b), [0,10]);
    const second = await saveFreeAnimalEvaluation(who, otherChild, secondWord, result(secondWord, true));
    assert.equal(second.awarded_points, 10);
    await assert.rejects(() => saveFreeAnimalEvaluation({ id: parent.id, role: 'user' }, otherChild, word, result(word, true)));
    assert.equal(await saveFreeAnimalEvaluation(who, otherChild, paidWord, result(paidWord, true)), null);
    await expectStatus(putProgress(other, otherChild, { total_score: base + 999 }), 403, 'forged speech score');
    const progress = await getProgress(other, otherChild);
    assert.equal(Number(progress.total_score), base + 20);
    assert.deepEqual(progress.level1_progress.animal_speech.rewarded_words.sort(), [word, secondWord].sort());
    assert.ok(progress.level1_progress.completed_words.includes(word));
    assert.ok(progress.level1_progress.completed_words.includes(secondWord));
    const stillFree = await access(other, otherChild);
    assert.equal(stillFree.access_mode, 'individual_free');
    assert.deepEqual(stillFree.allowed_levels, []);
  });

  await step('disabling new feature restores legacy policy', async () => {
    process.env.CARE_FREE_ACCESS_ENABLED = 'false';
    try {
      const legacy = await access(other, otherChild);
      assert.equal(legacy.access_mode, 'workspace_or_legacy');
      assert.deepEqual(legacy.free_groups, []);
      assert.deepEqual(legacy.allowed_levels, []);
    } finally {
      process.env.CARE_FREE_ACCESS_ENABLED = 'true';
    }
  });

  console.log(`\nFREE ANIMAL API: ${passed} GROUPS PASSED`);
} catch (error) {
  console.error('\nFREE ANIMAL API TEST FAILED:', error);
  process.exitCode = 1;
} finally {
  if (pool) await pool.end();
  net.Socket.prototype.connect = originalConnect;
  if (typeof originalFetch === 'function') globalThis.fetch = originalFetch;
}
