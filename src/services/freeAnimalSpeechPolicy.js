import { FREE_ANIMAL_WORDS, isFreeAnimalWord } from "./freeAnimalPolicy.js";

const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const validScore = value => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;

// Only server-created speech-recognition evaluation results are passed here.
// This is practice recognition, NOT an assessment of articulation or diagnosis.
export function mergeFreeAnimalSpeech(level1, word, evaluation) {
  if (!isFreeAnimalWord(word) || evaluation?.success !== true ||
      evaluation.evaluation_kind !== "speech_recognition_match" ||
      evaluation.targetText !== word || evaluation.recognition?.target_text !== word ||
      !validScore(evaluation.score) || typeof evaluation.isGood !== "boolean" ||
      typeof evaluation.recognition?.matched !== "boolean") return null;

  const previous = object(level1);
  const old = object(previous.animal_speech);
  const rewarded = new Set((Array.isArray(old.rewarded_words) ? old.rewarded_words : []).filter(isFreeAnimalWord));
  const oldScores = object(old.best_scores);
  const scores = Object.fromEntries(FREE_ANIMAL_WORDS.filter(w => validScore(oldScores[w])).map(w => [w, oldScores[w]]));
  const matched = evaluation.isGood && evaluation.recognition.matched;
  const awarded_points = matched && !rewarded.has(word) ? 10 : 0;
  if (matched) rewarded.add(word);
  scores[word] = Math.max(scores[word] ?? 0, evaluation.score);
  const words = [...new Set([...(Array.isArray(previous.completed_words) ? previous.completed_words : []), word])];
  return {
    level1_progress: {
      ...previous,
      completed_words: words,
      total_words_learned: words.length,
      animal_speech: {
        ...old,
        rewarded_words: [...rewarded],
        best_scores: scores,
        total_words: FREE_ANIMAL_WORDS.length,
        completed_count: rewarded.size,
      },
    },
    awarded_points,
    matched,
  };
}
