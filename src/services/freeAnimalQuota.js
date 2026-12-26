const EVALUATION_LIMIT = "CARE_FREE_DAILY_EVALUATIONS";
const TTS_LIMIT = "CARE_FREE_DAILY_TTS_REQUESTS";
const ENV_BY_ACTION = {
  evaluation: EVALUATION_LIMIT,
  upload: EVALUATION_LIMIT,
  recording: EVALUATION_LIMIT,
  tts: TTS_LIMIT,
};

export function configuredFreeLimit(action, env = process.env) {
  if (!Object.hasOwn(ENV_BY_ACTION, action)) return 0;
  const raw = env[ENV_BY_ACTION[action]];
  const value = Number(raw);
  if (!/^\d+$/.test(raw || "") || !Number.isSafeInteger(value) || value < 1 || value > 5000) return 0;
  return value;
}

// Atomic across concurrent requests and Cloud Run instances. Count requests
// before invoking the external provider or writing to storage. Failed provider
// calls count too, to allow retries without enabling unlimited provider usage.
export async function consumeFreeQuota(userId, action, db) {
  const limit = configuredFreeLimit(action);
  if (!userId || !limit) return false;

  const { rows } = await db.query(
    `INSERT INTO care_free_animal_usage (account_id, usage_day, action, used)
     VALUES ($1, (now() AT TIME ZONE 'UTC')::date, $2, 1)
     ON CONFLICT (account_id, usage_day, action) DO UPDATE
     SET used = care_free_animal_usage.used + 1
     WHERE care_free_animal_usage.used < $3
     RETURNING used`,
    [String(userId), action, limit],
  );
  return rows.length === 1;
}
