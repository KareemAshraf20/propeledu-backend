import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FREE_ANIMAL_WORDS, FREE_ANIMAL_GROUP, individualLearningPolicy,
  isFreeAnimalWord, isFreeAnimalSpeech, freeRecordingAllowed, mergeFreeProgress,
  freeEvaluationAllowed, isFreeAiRouteAllowed, isFreeRecordingUrl,
} from "../src/services/freeAnimalPolicy.js";
import { configuredFreeLimit, consumeFreeQuota } from "../src/services/freeAnimalQuota.js";

const standalone = { workspace_id: null, status: null, allowed_levels: null };
const opts = { owner: true, delegated: false, enabled: true };
test("feature flag off preserves legacy policy", () => {
  assert.equal(individualLearningPolicy(standalone, { ...opts, enabled: false }), null);
});
test("unlinked owner gets animals but no full level or general AI", () => {
  const a = individualLearningPolicy(standalone, opts);
  assert.equal(a.access_mode, "individual_free");
  assert.deepEqual(a.allowed_levels, []);
  assert.deepEqual(a.partial_levels, [1]);
  assert.deepEqual(a.free_groups, [FREE_ANIMAL_GROUP]);
  assert.equal(a.ai_enabled, false);
});
test("active paid individual gets exactly entitlement levels, simultaneously", () => {
  const levels = Array.from({ length: 11 }, (_, i) => i);
  const a = individualLearningPolicy({ ...standalone, allowed_levels: levels, ai_enabled: true, expires_at: "2999-01-01" }, opts);
  assert.deepEqual(a.allowed_levels, levels);
  assert.equal(a.access_mode, "individual_paid");
  assert.equal(a.ai_enabled, true);
});
test("does not upgrade a restricted custom package or empty package", () => {
  assert.deepEqual(individualLearningPolicy({ ...standalone, allowed_levels: [3, 5] }, opts).allowed_levels, [3, 5]);
  assert.deepEqual(individualLearningPolicy({ ...standalone, allowed_levels: [] }, opts).free_groups, []);
});
test("expired individual returns to free tier", () => {
  const a = individualLearningPolicy({ ...standalone, allowed_levels: [0, 1, 2], expires_at: "2000-01-01" }, opts);
  assert.equal(a.access_mode, "individual_free");
});
test("active, pending and archived centre students and delegates stay in workspace policy", () => {
  for (const status of ["active", "pending", "archived"]) {
    assert.equal(individualLearningPolicy({ ...standalone, workspace_id: "centre", status }, opts), null);
  }
  assert.equal(individualLearningPolicy(standalone, { ...opts, owner: false }), null);
  assert.equal(individualLearningPolicy(standalone, { ...opts, delegated: true }), null);
});
test("40 exact animal words, no other group", () => {
  assert.equal(FREE_ANIMAL_WORDS.length, 40);
  assert.equal(new Set(FREE_ANIMAL_WORDS).size, 40);
  for (const word of FREE_ANIMAL_WORDS) assert.ok(isFreeAnimalWord(word));
  assert.equal(isFreeAnimalWord("تفاحة"), false);
  assert.equal(isFreeAnimalWord("حصان وتفاحة"), false);
  assert.equal(isFreeAnimalWord({ word: "حصان" }), false);
});
test("free recording limited to level 1 word from allowlist", () => {
  assert.ok(freeRecordingAllowed({ level: 1, exercise_type: "word", target_text: "حصان" }));
  for (const recording of [
    { level: 0, exercise_type: "word", target_text: "حصان" },
    { level: 1, exercise_type: "word", target_text: "تفاحة" },
    { level: 1, exercise_type: "sentence", target_text: "حصان" },
  ]) assert.equal(freeRecordingAllowed(recording), false);
});
test("progress adds valid animal and keeps prior paid words/fields", () => {
  const old = { level1_progress: { completed_words: ["تفاحة", "حصان"], total_words_learned: 2, other: { score: 3 } }, current_level: 4 };
  const next = mergeFreeProgress({ level1_progress: { completed_words: ["حصان", "قطة"], total_words_learned: 99999 } }, old);
  assert.deepEqual(next, { completed_words: ["تفاحة", "حصان", "قطة"], total_words_learned: 3, other: { score: 3 } });
  assert.equal(old.level1_progress.completed_words.length, 2);
});
test("forged activity, points, level, or word change rejected", () => {
  const old = { level1_progress: { completed_words: ["حصان"] }, current_level: 1, total_score: 5 };
  for (const patch of [
    { level1_progress: { completed_words: ["تفاحة"] } },
    { level1_progress: { completed_words: ["حصان"], food_game: true } },
    { level2_progress: { finished: true } },
    { current_level: 2 },
    { total_score: 10000 },
    { badges: ["fake"] },
  ]) assert.equal(mergeFreeProgress(patch, old), null);
});
test("free TTS permits only finite words and fixed phrases", () => {
  assert.ok(isFreeAnimalSpeech("حصان"));
  assert.ok(isFreeAnimalSpeech("حاول مرة أخرى، أنت تستطيع!"));
  assert.equal(isFreeAnimalSpeech("اكتب أي قصيدة"), false);
});
test("free AI denies arbitrary text chat/LLM and accepts only 3 explicit POST routes", () => {
  for (const path of ["/chat", "/invoke-llm", "/word-teacher", "/speech-to-text", "/teacher", "/text-to-speech-gemini"]) {
    assert.equal(isFreeAiRouteAllowed("POST", path), false);
  }
  assert.ok(isFreeAiRouteAllowed("POST", "/evaluate-speech"));
  assert.ok(isFreeAiRouteAllowed("POST", "/play-word"));
  assert.ok(isFreeAiRouteAllowed("POST", "/text-to-speech-openai"));
  assert.equal(isFreeAiRouteAllowed("GET", "/evaluate-speech"), false);
});
test("evaluate requires Arabic word, bounded audio, and no semantic mode", () => {
  const file = { size: 1000, mimetype: "audio/webm" };
  const body = { targetText: "حصان", language: "ar", semanticMode: "false" };
  assert.ok(freeEvaluationAllowed(body, file));
  assert.equal(freeEvaluationAllowed({ ...body, targetText: "تفاحة" }, file), false);
  assert.equal(freeEvaluationAllowed({ ...body, semanticMode: "true" }, file), false);
  assert.equal(freeEvaluationAllowed({ ...body, language: "en" }, file), false);
  assert.equal(freeEvaluationAllowed(body, { ...file, size: 3 * 1024 * 1024 }), false);
  assert.equal(freeEvaluationAllowed(body, { ...file, mimetype: "text/plain" }), false);
});
test("recording URL belongs to the exact child and private bucket", () => {
  const url = "https://storage.googleapis.com/my-bucket/recordings/child-1/a.webm";
  assert.ok(isFreeRecordingUrl(url, "my-bucket", "child-1"));
  assert.equal(isFreeRecordingUrl(url, "my-bucket", "child-2"), false);
  assert.equal(isFreeRecordingUrl(url.replace("storage.googleapis.com", "example.com"), "my-bucket", "child-1"), false);
  assert.equal(isFreeRecordingUrl(url.replace("a.webm", "../child-2/a.webm"), "my-bucket", "child-1"), false);
});
test("quota requires explicit valid settings", () => {
  assert.equal(configuredFreeLimit("evaluation", {}), 0);
  assert.equal(configuredFreeLimit("evaluation", { CARE_FREE_DAILY_EVALUATIONS: "30" }), 30);
  assert.equal(configuredFreeLimit("recording", { CARE_FREE_DAILY_EVALUATIONS: "30" }), 30);
  assert.equal(configuredFreeLimit("tts", { CARE_FREE_DAILY_TTS_REQUESTS: "300" }), 300);
  for (const raw of ["0", "-3", "1e3", "2.5", "9000"]) {
    assert.equal(configuredFreeLimit("evaluation", { CARE_FREE_DAILY_EVALUATIONS: raw }), 0);
  }
  assert.equal(configuredFreeLimit("toString", {}), 0);
});
test("quota sends account-scoped atomic upsert and denies exhausted result", async () => {
  const key = "CARE_FREE_DAILY_EVALUATIONS";
  const previous = process.env[key];
  process.env[key] = "30";
  try {
    let params, sql;
    const db = { query: async (q, p) => { sql = q; params = p; return { rows: [{ used: 1 }] }; } };
    assert.equal(await consumeFreeQuota("account-1", "evaluation", db), true);
    assert.deepEqual(params, ["account-1", "evaluation", 30]);
    assert.match(sql, /ON CONFLICT \(account_id, usage_day, action\)/);
    assert.match(sql, /WHERE care_free_animal_usage.used < \$3/);
    assert.equal(await consumeFreeQuota("account-1", "evaluation", { query: async () => ({ rows: [] }) }), false);
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});
