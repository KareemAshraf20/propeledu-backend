import { resolveChildRecordingObjectName } from "./recordingStoragePolicy.js";
import { isDeepStrictEqual } from "node:util";

export const FREE_ANIMAL_GROUP = "level1.animals";
export const FREE_ANIMAL_WORDS = Object.freeze([
  "حصان",
  "ماعز",
  "بقرة",
  "خروف",
  "حمار",
  "دجاجة",
  "كتكوت",
  "قطة",
  "كلب",
  "أسد",
  "غزال",
  "دُب",
  "حمار وحشي",
  "زرافة",
  "فيل",
  "باندا",
  "قرد",
  "ذئب",
  "أرنب",
  "نمر",
  "فرس النهر",
  "ثعلب",
  "جمل",
  "ببغاء",
  "حمامة",
  "ديك",
  "بطة",
  "طاووس",
  "بُومة",
  "بطريق",
  "نِسر",
  "غُراب",
  "ثُعبان",
  "تمساح",
  "سِحلية",
  "نحلة",
  "فراشة",
  "صرصار",
  "ذُبابة",
  "عنكبوت"
]);
const wordSet = new Set(FREE_ANIMAL_WORDS);
export const isFreeAnimalWord = (value) => typeof value === "string" && wordSet.has(value);

export function validEntitlement(row, now = Date.now()) {
  return Array.isArray(row.allowed_levels) &&
    (!row.expires_at || new Date(row.expires_at).getTime() > now);
}

// Returns null for linked children; their existing workspace rules still apply.
// An explicitly empty, unexpired entitlement does not grant free access.
export function individualLearningPolicy(row, { owner, delegated, enabled, now = Date.now() }) {
  if (!enabled || !owner || delegated || row.workspace_id != null || row.status != null) return null;
  const paid = validEntitlement(row, now);
  if (paid) return {
    access_mode: "individual_paid",
    allowed_levels: [...row.allowed_levels],
    paid_levels: [...row.allowed_levels],
    free_groups: [],
    partial_levels: [],
    ai_enabled: !!row.ai_enabled && row.allowed_levels.length > 0,
    specialist_enabled: false,
    expires_at: row.expires_at || null,
    status: "active",
  };
  return {
    access_mode: "individual_free",
    allowed_levels: [],
    paid_levels: [],
    free_groups: [FREE_ANIMAL_GROUP],
    partial_levels: [1],
    ai_enabled: false, // General AI access must never imply free scoped AI.
    free_animal_ai_enabled: true,
    specialist_enabled: false,
    expires_at: null,
    status: "active",
  };
}

export function freeRecordingAllowed(recording) {
  return recording.level === 1 && recording.exercise_type === "word" &&
    isFreeAnimalWord(recording.target_text);
}

// Only allow new completion evidence for the named 40 words.
// Preserve all other progress, including historic paid activities.
export function mergeFreeProgress(patch, old = {}) {
  for (const [key, value] of Object.entries(patch)) {
    if (key === "language_preference" || key === "level1_progress") continue;
    if (!isDeepStrictEqual(value, old[key] ?? (key.endsWith("_progress") ? {} : undefined))) return null;
  }
  const previous = old.level1_progress || {};
  if (patch.level1_progress === undefined) return { ...previous };
  const incoming = patch.level1_progress;
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return null;
  for (const [key, value] of Object.entries(incoming)) {
    if (key === "completed_words" || key === "total_words_learned") continue;
    if (!isDeepStrictEqual(value, previous[key])) return null;
  }
  const previousWords = Array.isArray(previous.completed_words) ? previous.completed_words : [];
  if (!Array.isArray(incoming.completed_words)) return null;
  const oldWords = new Set(previousWords);
  if (incoming.completed_words.some(word => typeof word !== "string" || (!oldWords.has(word) && !isFreeAnimalWord(word)))) return null;
  const completed = [...new Set([...previousWords, ...incoming.completed_words])];
  return { ...previous, completed_words: completed, total_words_learned: completed.length };
}

// Fixed utterances only; never use child names, exception messages, or arbitrary prompts
// in the free TTS path. Exact matching keeps the synthesis cache bounded.
export const FREE_ANIMAL_PHRASES = Object.freeze([
  "أهلاً! أنا رائد. هيا نتعلم معًا!",
  "هل تريد سماع الكلمة مرة أخرى أم أنت جاهز للتسجيل؟",
  "لم أسمع شيئًا، حاول مرة أخرى!",
  "لم أسمع بوضوح، تحدث بصوت أعلى!",
  "تعذر التقييم، حاول مرة أخرى.",
  "ممتاز! قلت الكلمة بشكل واضح.",
  "حاول مرة أخرى، أنت تستطيع!",
  "أحسنت على المحاولة! تعلمناها معًا.",
  "اضغط على الميكروفون وقول الكلمة.",
]);
const phraseSet = new Set([
  ...FREE_ANIMAL_PHRASES,
  ...FREE_ANIMAL_WORDS.flatMap(word => [
    `أين ${word}؟`,
    `أحسنت! هذا ${word}`,
    `الإجابة الصحيحة هي ${word}`,
  ]),
]);
export const isFreeAnimalSpeech = (value) => isFreeAnimalWord(value) || phraseSet.has(value);
export function freeEvaluationAllowed(body, file) {
  return !!(isFreeAnimalWord(body?.targetText) &&
    (body.language === undefined || body.language === "ar") &&
    (body.semanticMode === undefined || body.semanticMode === false || body.semanticMode === "false") &&
    file && file.size > 0 && file.size <= 2 * 1024 * 1024 &&
    /^audio\/(webm|ogg|mp4|wav|mpeg|x-wav|aac|flac)(;.*)?$/i.test(file.mimetype || ""));
}

const allowedAiPaths = new Set(["/evaluate-speech", "/text-to-speech-openai", "/play-word"]);
export function isFreeAiRouteAllowed(method, path) {
  return method === "POST" && typeof path === "string" && allowedAiPaths.has(path.replace(/\/$/, ""));
}

export function isFreeRecordingUrl(value, bucket, studentId) {
  return typeof value === "string" && !!bucket &&
    value.startsWith(`https://storage.googleapis.com/${bucket}/`) &&
    !!resolveChildRecordingObjectName(value, bucket, studentId);
}
