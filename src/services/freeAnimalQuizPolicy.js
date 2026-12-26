import { FREE_ANIMAL_WORDS } from "./freeAnimalPolicy.js";

// Stable group IDs, matching AnimalCategories. Only these 40 known words count.
export const FREE_ANIMAL_QUIZ_GROUPS = Object.freeze({
  farm: Object.freeze(FREE_ANIMAL_WORDS.slice(0, 9)),
  wild: Object.freeze(FREE_ANIMAL_WORDS.slice(9, 23)),
  birds: Object.freeze(FREE_ANIMAL_WORDS.slice(23, 32)),
  reptiles: Object.freeze(FREE_ANIMAL_WORDS.slice(32, 35)),
  insects: Object.freeze(FREE_ANIMAL_WORDS.slice(35, 40)),
});

export function scoreFreeAnimalQuiz(group, answers) {
  if (typeof group !== "string" || !Object.hasOwn(FREE_ANIMAL_QUIZ_GROUPS, group)) return null;
  const words = FREE_ANIMAL_QUIZ_GROUPS[group];
  if (!Array.isArray(answers) || answers.length !== words.length) return null;
  const seen = new Set();
  let correct = 0;
  for (const answer of answers) {
    if (!answer || !words.includes(answer.target) || !words.includes(answer.selected) || seen.has(answer.target)) return null;
    seen.add(answer.target);
    if (answer.target === answer.selected) correct++;
  }
  return { correct_answers: correct, total_questions: words.length, last_score: correct * 10 };
}

export function mergeFreeAnimalQuiz(level1, group, answers) {
  const result = scoreFreeAnimalQuiz(group, answers);
  if (!result) return null;
  const prior = level1?.animal_quizzes || {};
  const old = prior[group];
  const stored = old?.best_score;
  const max = result.total_questions * 10;
  const previousBest = Number.isInteger(stored) && stored >= 0 && stored <= max && stored % 10 === 0 ? stored : 0;
  const best_score = Math.max(previousBest, result.last_score);
  const awarded_points = best_score - previousBest;
  const record = { ...old, ...result, completed: true, best_score };
  return {
    level1_progress: { ...level1, animal_quizzes: { ...prior, [group]: record } },
    ...record,
    awarded_points,
  };
}
