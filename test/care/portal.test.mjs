import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import request from "supertest";
process.env.NODE_ENV = "test";
process.env.CARE_ACCESS_ENFORCED = "true";
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "#firebase-admin")
      return {
        url:
          "data:text/javascript," +
          encodeURIComponent(
            `export default {initializeApp(){return {}},credential:{applicationDefault(){return {}}},auth(){return {verifyIdToken:async token=>{if(!globalThis.careTokens[token])throw Error('invalid');return globalThis.careTokens[token]}}}}`,
          ),
        shortCircuit: true,
      };
    return next(spec, ctx);
  },
});
const db = new PGlite();
await db.exec(`CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),email text UNIQUE NOT NULL,auth_provider_id text UNIQUE,role text DEFAULT 'user',gender text DEFAULT 'male',created_at timestamptz DEFAULT now());
CREATE TABLE student_profiles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid REFERENCES users(id),child_name text,child_age text,parent_relation text,goals jsonb DEFAULT '[]',study_plan jsonb DEFAULT '{}',onboarding_completed boolean DEFAULT false,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
CREATE TABLE progress(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),student_profile_id uuid UNIQUE REFERENCES student_profiles(id),current_level smallint DEFAULT 1,level1_progress jsonb DEFAULT '{}',level2_progress jsonb DEFAULT '{}',level3_progress jsonb DEFAULT '{}',level4_progress jsonb DEFAULT '{}',total_score integer DEFAULT 0,badges jsonb DEFAULT '[]',language_preference text DEFAULT 'both',created_at timestamptz DEFAULT now());
CREATE TABLE recordings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),student_profile_id uuid REFERENCES student_profiles(id),level smallint,exercise_type text,target_text text,audio_file_url text,ai_feedback jsonb DEFAULT '{}',attempts integer DEFAULT 1,success boolean DEFAULT false,created_at timestamptz DEFAULT now());`);
const migration = await readFile(
  new URL("../../migrations/20261010_teacher_portal.sql", import.meta.url),
  "utf8",
);
await db.exec(migration);
await db.exec(migration);
await db.exec(await readFile(
  new URL("../../migrations/20261226_auth_email_verification.sql", import.meta.url),
  "utf8",
));
const { pool } = await import("../../src/db.js");
pool.query = (t, p) => db.query(t, p);
pool.connect = async () => ({ query: pool.query, release() { } });
const { createApp } = await import("../../src/app.js");
const app = createApp();
const ids = {};
globalThis.careTokens = {};
for (const name of ["admin", "manager", "teacher", "stranger", "parent"]) {
  ids[name] = (
    await db.query("INSERT INTO users(email,role) VALUES($1,$2) RETURNING id", [
      `${name}@example.test`,
      name === "admin" ? "admin" : "user",
    ])
  ).rows[0].id;
  globalThis.careTokens[name] = {
    uid: `test-${name}`,
    email: `${name}@example.test`,
    email_verified: true,
  };
}
let count = 0;
const check = (c, label) => {
  assert.ok(c, label);
  count++;
  console.log("PASS", label);
};
async function api(user, method, path, body, status = 200) {
  let q = request(app)
  [method](`/api/care${path}`)
    .set("Authorization", `Bearer ${user}`);
  if (body !== undefined) q = q.send(body);
  const r = await q;
  assert.equal(r.status, status, `${path}: ${JSON.stringify(r.body)}`);
  return r.body;
}
const w = await api(
  "admin",
  "post",
  "/workspaces",
  {
    name: "جهة تجريبية",
    kind: "center",
    manager_email: "manager@example.test",
  },
  201,
);
await api(
  "teacher",
  "post",
  "/workspaces",
  { name: "x", kind: "center", manager_email: "teacher@example.test" },
  403,
);
check(true, "teacher cannot create workspace");
await api("manager", "post", `/workspaces/${w.id}/members`, {
  email: "teacher@example.test",
});
const student = (
  await db.query(
    "INSERT INTO student_profiles(user_id,child_name,child_age) VALUES($1,'طفل تجريبي','5') RETURNING id",
    [ids.parent],
  )
).rows[0].id;
await db.query(
  'INSERT INTO progress(student_profile_id,total_score,level3_progress) VALUES($1,200,\'{"colors_game":{"completed":true,"best_score":200}}\')',
  [student],
);
await api(
  "parent",
  "post",
  `/students/${student}/link`,
  { workspace_id: w.id },
  201,
);
await api("teacher", "get", `/students/${student}`, undefined, 403);
await api("manager", "get", `/students/${student}`, undefined, 403);
check(true, "pending links hide history");
const manage = {
  teacher_id: ids.teacher,
  status: "active",
  birth_date: null,
  diagnosis: "",
  iq_note: "",
  education: "روضة",
};
await api("manager", "put", `/students/${student}/manage`, manage);
await api("teacher", "get", `/students/${student}`, undefined, 403);
check(true, "no specialist package means no teacher access");
const pack = {
  allowed_levels: [1, 3],
  ai_enabled: false,
  specialist_enabled: true,
  expires_at: null,
  reference: "TEST-ONLY",
};
await api("teacher", "put", `/students/${student}/package`, pack, 403);
await api("manager", "put", `/students/${student}/package`, pack, 403);
await api("admin", "put", `/students/${student}/package`, pack);
await api(
  "teacher",
  "put",
  `/students/${student}/levels`,
  { enabled_levels: [3, 9] },
  403,
);
await api("teacher", "put", `/students/${student}/levels`, {
  enabled_levels: [3],
});
check(true, "paid level ceiling enforced");
await api("stranger", "get", `/students/${student}`, undefined, 403);
await api("teacher", "put", `/students/${student}/manage`, manage, 403);
check(true, "cross-account access and teacher profile changes denied");
const plan = await api(
  "teacher",
  "post",
  `/students/${student}/plans`,
  { title: "خطة", starts_on: "2026-10-10", ends_on: null },
  201,
);
await api(
  "parent",
  "post",
  `/students/${student}/plans`,
  { title: "x", starts_on: "2026-10-10", ends_on: null },
  403,
);
await api(
  "teacher",
  "post",
  `/plans/${plan.id}/goals`,
  { catalog_id: "body", criteria: "شرط" },
  403,
);
await api(
  "teacher",
  "post",
  `/plans/${plan.id}/goals`,
  { catalog_id: "colors", target_text: "أحمر", criteria: "ثلاث محاولات صحيحة" },
  201,
);
const detail = await api("teacher", "get", `/students/${student}`);
const goal = detail.goals[0];
check(
  goal.status === "planned" && goal.activity_evidence.best_score === 200,
  "game completion does not auto-master",
);
await api(
  "teacher",
  "put",
  `/goals/${goal.id}`,
  { status: "mastered", evidence: "" },
  400,
);
await api("teacher", "put", `/goals/${goal.id}`, {
  status: "mastered",
  evidence: "ثلاث محاولات صحيحة",
});
for (const [text, visibility] of [
  ["PRIVATE-STAFF-NOTE", "staff"],
  ["ملاحظة للأسرة", "family"],
])
  await api(
    "teacher",
    "post",
    `/students/${student}/notes`,
    { text, visibility, session_date: "2026-10-10" },
    201,
  );
const parent = await api("parent", "get", `/students/${student}`);
check(
  parent.notes.length === 1 &&
  !JSON.stringify(parent).includes("PRIVATE-STAFF-NOTE"),
  "parent never receives staff notes",
);
const report = await api(
  "teacher",
  "post",
  `/students/${student}/reports`,
  {},
  201,
);
const snapshot = await api("parent", "get", `/reports/${report.id}`);
check(
  !JSON.stringify(snapshot).includes("PRIVATE-STAFF-NOTE"),
  "report excludes staff notes",
);
await api("teacher", "put", `/goals/${goal.id}`, {
  status: "in_progress",
  evidence: "إعادة تدريب",
});
check(
  (await api("parent", "get", `/reports/${report.id}`)).snapshot.goals[0]
    .status === "mastered",
  "report immutable",
);
const ai = await request(app)
  .post("/api/ai/chat")
  .set("Authorization", "Bearer parent")
  .send({ message: "hello" });
check(ai.status === 403, "AI denied before provider call");
const save = await request(app)
  .put(`/api/student-profiles/${student}/progress`)
  .set("Authorization", "Bearer parent")
  .send({ level9_progress: { completed: true } });
check(save.status === 403, "unpaid progress write rejected");
const color = await request(app)
  .post(`/api/student-profiles/${student}/colors-result`)
  .set("Authorization", "Bearer parent")
  .send({ score: 200 });
check(
  color.status === 200 &&
  color.body.awarded_points === 0 &&
  color.body.total_score === 200,
  "historical points preserved",
);
await api("manager", "post", `/workspaces/${w.id}/members`, {
  email: "teacher@example.test",
  active: false,
});
await api("teacher", "get", `/students/${student}`, undefined, 403);
await api("teacher", "get", `/reports/${report.id}`, undefined, 403);
check(true, "revocation immediately effective");
await api("manager", "post", `/workspaces/${w.id}/members`, {
  email: "teacher@example.test",
  active: true,
});
await api("admin", "put", `/students/${student}/package`, {
  ...pack,
  expires_at: "2020-01-01T00:00:00.000Z",
});
await api("teacher", "get", `/students/${student}`, undefined, 403);
await api("parent", "get", `/reports/${report.id}`);
check(true, "expiry denies teacher; parent retains reports");
await api("admin", "put", `/students/${student}/package`, pack);
await api("manager", "put", `/students/${student}/manage`, {
  ...manage,
  status: "archived",
});
await api("teacher", "get", `/students/${student}`, undefined, 403);
await api("parent", "get", `/reports/${report.id}`);
check(true, "archive retains parent history");
check(
  (await db.query("SELECT count(*)::int AS count FROM care_audit")).rows[0]
    .count > 5,
  "audit entries recorded",
);
console.log(
  `${count} assertions passed. PostgreSQL engine via PGlite; synthetic data only.`,
);
await db.close();
await pool.end();
