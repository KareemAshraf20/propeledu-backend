import { test } from "node:test";
import assert from "node:assert/strict";
import { FREE_ANIMAL_QUIZ_GROUPS, mergeFreeAnimalQuiz, scoreFreeAnimalQuiz } from "../src/services/freeAnimalQuizPolicy.js";
import { FREE_ANIMAL_WORDS, mergeFreeProgress } from "../src/services/freeAnimalPolicy.js";
import { resolveTtsCache } from "../src/services/freeTtsCachePolicy.js";

const answers = (group, correct) => FREE_ANIMAL_QUIZ_GROUPS[group].map((target, i, words) => ({
  target, selected: i < correct ? target : words[(i + 1) % words.length],
}));

test("the five exact groups cover 40 distinct free words", () => {
  assert.deepEqual(Object.values(FREE_ANIMAL_QUIZ_GROUPS).flat(), FREE_ANIMAL_WORDS);
  assert.deepEqual(Object.values(FREE_ANIMAL_QUIZ_GROUPS).map(words => words.length), [9,14,9,3,5]);
});
test("farm quiz earns 10 points per correct answer", () => {
  assert.deepEqual(scoreFreeAnimalQuiz("farm", answers("farm", 9)),
    { correct_answers: 9, total_questions: 9, last_score: 90 });
  assert.equal(scoreFreeAnimalQuiz("farm", answers("farm", 5)).last_score, 50);
});
test("replay and improvement use best-score delta and preserve other progress", () => {
  const prior = { completed_words: ["تفاحة","حصان"], total_words_learned: 2, paid_game: { best_score: 50 } };
  const first = mergeFreeAnimalQuiz(prior, "farm", answers("farm", 5));
  assert.equal(first.awarded_points, 50);
  const perfect = mergeFreeAnimalQuiz(first.level1_progress, "farm", answers("farm", 9));
  assert.equal(perfect.awarded_points, 40);
  const replay = mergeFreeAnimalQuiz(perfect.level1_progress, "farm", answers("farm", 9));
  assert.equal(replay.awarded_points, 0);
  const worse = mergeFreeAnimalQuiz(replay.level1_progress, "farm", answers("farm", 2));
  assert.equal(worse.best_score, 90);
  assert.equal(worse.last_score, 20);
  assert.equal(worse.awarded_points, 0);
  const insects = mergeFreeAnimalQuiz(worse.level1_progress, "insects", answers("insects", 5));
  assert.equal(insects.awarded_points, 50);
  assert.deepEqual(insects.level1_progress.completed_words, prior.completed_words);
  assert.deepEqual(insects.level1_progress.paid_game, prior.paid_game);
  assert.equal(insects.level1_progress.animal_quizzes.farm.best_score, 90);
});
test("reject incomplete, repeated, foreign words, and non-group IDs", () => {
  const valid = answers("farm", 9);
  assert.equal(scoreFreeAnimalQuiz("farm", valid.slice(1)), null);
  assert.equal(scoreFreeAnimalQuiz("farm", [...valid.slice(1), valid[1]]), null);
  assert.equal(scoreFreeAnimalQuiz("farm", [{ ...valid[0], selected: "تفاحة" }, ...valid.slice(1)]), null);
  assert.equal(scoreFreeAnimalQuiz("farm", [{ ...valid[0], target: "أسد" }, ...valid.slice(1)]), null);
  assert.equal(scoreFreeAnimalQuiz("vegetables", valid), null);
  assert.equal(scoreFreeAnimalQuiz("__proto__", valid), null);
});
test("free word progress preserves quizzes and generic writes cannot forge points", () => {
  const quiz = mergeFreeAnimalQuiz({}, "farm", answers("farm", 9));
  const old = { total_score: 90, level1_progress: quiz.level1_progress };
  const update = mergeFreeProgress({ level1_progress: { completed_words: ["حصان"] } }, old);
  assert.deepEqual(update.animal_quizzes, quiz.level1_progress.animal_quizzes);
  assert.equal(mergeFreeProgress({ total_score: 900 }, old), null);
  assert.equal(mergeFreeProgress({ level1_progress: { completed_words: ["حصان"], animal_quizzes: { farm: { best_score: 900 } } } }, old), null);
});
test("cached fixed speech skips quota, cache miss reserves, paid bypasses free cap", async () => {
  let quotaCalls = 0;
  const consumeQuota = async () => { quotaCalls++; return false; };
  assert.deepEqual(await resolveTtsCache({ getCached: async () => "audio-ref", free: true, consumeQuota }), { cached: "audio-ref", allowed: true });
  assert.equal(quotaCalls, 0);
  assert.deepEqual(await resolveTtsCache({ getCached: async () => null, free: true, consumeQuota }), { cached: null, allowed: false });
  assert.equal(quotaCalls, 1);
  assert.deepEqual(await resolveTtsCache({ getCached: async () => null, free: false, consumeQuota }), { cached: null, allowed: true });
  assert.equal(quotaCalls, 1);
  assert.equal((await resolveTtsCache({ getCached: async () => null, free: true, consumeQuota: async () => true })).allowed, true);
});
