import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeFreeAnimalSpeech } from "../src/services/freeAnimalSpeechPolicy.js";
import { mergeFreeProgress, FREE_ANIMAL_WORDS } from "../src/services/freeAnimalPolicy.js";
import { MAX_RECORDING_BYTES, recordingAudioMetadata, readBoundedRecording } from "../src/services/recordingAudioPolicy.js";

const evaluation = (word, matched, score = matched ? 100 : 50) => ({
  success: true, score, isGood: matched, targetText: word,
  evaluation_kind: "speech_recognition_match",
  recognition: { matched, target_text: word },
});
test("failed recognition saves practice but gives no points; first match earns 10", () => {
  const prior = { completed_words: ["تفاحة"], animal_quizzes: { farm: { best_score: 90 } } };
  const failed = mergeFreeAnimalSpeech(prior, "حصان", evaluation("حصان", false));
  assert.equal(failed.awarded_points, 0);
  assert.deepEqual(failed.level1_progress.completed_words, ["تفاحة", "حصان"]);
  const correct = mergeFreeAnimalSpeech(failed.level1_progress, "حصان", evaluation("حصان", true));
  assert.equal(correct.awarded_points, 10);
  assert.equal(correct.level1_progress.animal_speech.best_scores["حصان"], 100);
  assert.equal(correct.level1_progress.animal_speech.completed_count, 1);
  assert.deepEqual(correct.level1_progress.animal_quizzes, prior.animal_quizzes);
  const repeated = mergeFreeAnimalSpeech(correct.level1_progress, "حصان", evaluation("حصان", true));
  assert.equal(repeated.awarded_points, 0);
  const laterWrong = mergeFreeAnimalSpeech(repeated.level1_progress, "حصان", evaluation("حصان", false));
  assert.equal(laterWrong.awarded_points, 0);
  assert.equal(laterWrong.level1_progress.animal_speech.best_scores["حصان"], 100);
  assert.equal(laterWrong.level1_progress.animal_speech.completed_count, 1);
  assert.equal(laterWrong.level1_progress.total_words_learned, 2);
});
test("all free speech rewards are bounded to 400 points", () => {
  let progress = {}, total = 0;
  for (const word of [...FREE_ANIMAL_WORDS, ...FREE_ANIMAL_WORDS]) {
    const next = mergeFreeAnimalSpeech(progress, word, evaluation(word, true));
    total += next.awarded_points;
    progress = next.level1_progress;
  }
  assert.equal(total, 400);
  assert.equal(progress.animal_speech.completed_count, 40);
});
test("no reward for wrong word, failed evaluation, arbitrary evaluation mode, or invalid scores", () => {
  assert.equal(mergeFreeAnimalSpeech({}, "تفاحة", evaluation("تفاحة", true)), null);
  const valid = evaluation("حصان", true);
  for (const patch of [
    { success: false }, { score: 101 }, { score: "100" },
    { targetText: "خروف" }, { evaluation_kind: "semantic" }, { recognition: { matched: true, target_text: "قطة" } },
  ]) assert.equal(mergeFreeAnimalSpeech({}, "حصان", { ...valid, ...patch }), null);
  assert.equal(mergeFreeAnimalSpeech({}, "حصان", { ...valid, isGood: false }).awarded_points, 0);
});
test("generic free progress preserves the speech ledger and cannot forge rewards", () => {
  const result = mergeFreeAnimalSpeech({}, "حصان", evaluation("حصان", true));
  const old = { total_score: 10, level1_progress: result.level1_progress };
  assert.deepEqual(mergeFreeProgress({ level1_progress: { completed_words: ["قطة"] } }, old).animal_speech,
    result.level1_progress.animal_speech);
  assert.equal(mergeFreeProgress({ total_score: 999 }, old), null);
  assert.equal(mergeFreeProgress({ level1_progress: { completed_words: ["حصان"], animal_speech: { rewarded_words: ["حصان", "قطة"] } } }, old), null);
});
test("audio metadata accepts common recording formats and rejects bad size/type", () => {
  for (const [file, type] of [["a.webm","audio/webm"], ["a.m4a","audio/mp4"], ["a.wav","audio/wav"], ["a.mp3","audio/mpeg"], ["a.ogg","audio/ogg"]]) {
    assert.deepEqual(recordingAudioMetadata(file, { size: "20", contentType: type }), { size: 20, contentType: type });
  }
  for (const size of [0, -1, MAX_RECORDING_BYTES + 1, "invalid", null]) {
    assert.equal(recordingAudioMetadata("a.webm", { size, contentType: "audio/webm" }), null);
  }
  assert.equal(recordingAudioMetadata("a.webm", { size: 20, contentType: "text/html" }), null);
});
test("bounded audio reader validates metadata before download and reads the validated generation", async () => {
  let downloads = 0;
  const bytes = Buffer.from([1,2,3,4]);
  const result = await readBoundedRecording({
    objectName: "recordings/id/a.webm",
    getMetadata: async () => ({ size: "4", contentType: "audio/webm", generation: "12345" }),
    download: async generation => { downloads++; assert.equal(generation, "12345"); return bytes; },
  });
  assert.deepEqual(result, { buffer: bytes, contentType: "audio/webm" });
  assert.equal(await readBoundedRecording({
    objectName: "a.webm", getMetadata: async () => ({ size: MAX_RECORDING_BYTES + 1 }),
    download: async () => { downloads++; return bytes; },
  }), null);
  assert.equal(downloads, 1);
  assert.equal(await readBoundedRecording({
    objectName: "a.webm", getMetadata: async () => ({ size: 5, contentType: "audio/webm" }),
    download: async () => bytes,
  }), null);
});
