import { chatCompletion, transcribeWithWhisper } from './openai.service.js';

// --- Arabic text normalization -------------------------------------------
function normalize(s) {
  return (s || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670]/g, '') // tashkeel + dagger alef
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ةه]/g, 'ه')
    .replace(/[يى]/g, 'ي')
    .replace(/[ؤئ]/g, 'ء')
    .replace(/[\p{P}\p{S}]/gu, '')
    .replace(/\u0640/g, ''); // tatweel
}

function stripPrefix(w) {
  if (w.length <= 3) return w;
  let stripped = w;
  for (let i = 0; i < 2; i++) {
    if (stripped.length > 3 && /^[وفبلس]/.test(stripped)) {
      const candidate = stripped.slice(1);
      if (candidate.length >= 3) stripped = candidate;
    }
    if (stripped.length > 3 && stripped.startsWith('ال')) {
      stripped = stripped.slice(2);
    }
  }
  return stripped;
}

function toWords(s) {
  return normalize(s).split(' ').filter((w) => w.length > 0).map(stripPrefix);
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] : Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]) + 1;
    }
  }
  return dp[m][n];
}

function wordSimilarity(a, b) {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshtein(a, b) / maxLen;
}

function wordsMatch(tw, tw2) {
  if (wordSimilarity(tw, tw2) >= 0.6) return true;
  if (tw.length >= 3 && tw2.includes(tw)) return true;
  if (tw2.length >= 3 && tw.includes(tw2)) return true;
  return false;
}

function extractJson(text) {
  const cleaned = text.replace(/```json\s*/g, '').replace(/```\s*/g, '');
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

const MIME_TO_EXT = {
  'audio/webm': 'webm',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/aac': 'aac',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
};

/**
 * Full pronunciation evaluation pipeline: Whisper transcription + rule-based
 * scoring, with GPT as a tiebreaker for borderline cases. Ported 1:1 from
 * Base44's evaluateSpeechWhisper function.
 *
 * @param {Buffer} audioBuffer
 * @param {string} mimeType
 * @param {string} targetText
 * @param {{ language?: 'ar'|'en', semanticMode?: boolean, allowLlmReview?: boolean }} opts
 */
export async function evaluateSpeech(audioBuffer, mimeType, targetText, { language = 'ar', semanticMode = false, allowLlmReview = true } = {}) {
  if (audioBuffer.length < 500) {
    return {
      success: false,
      error: language === 'ar' ? 'التسجيل قصير جداً. تحدث لفترة أطول وحاول مرة أخرى.' : 'Recording too short. Please record for longer and try again.',
    };
  }

  mimeType = (mimeType || 'audio/webm').split(';')[0].toLowerCase();
  const fileExt = MIME_TO_EXT[mimeType] || 'webm';
  const transcription = await transcribeWithWhisper(audioBuffer, {
    filename: `audio.${fileExt}`,
    mimeType,
    language: language === 'ar' ? 'ar' : 'en',
  });

  const normTranscription = normalize(transcription);
  const normTarget = normalize(targetText);

  if (normTranscription.replace(/\s/g, '').length < 2) {
    return {
      success: true,
      score: 15,
      isGood: false,
      feedback: language === 'ar' ? 'لم أسمع بوضوح. قل الجملة بصوت أعلى!' : 'I did not hear clearly. Speak louder!',
      transcription,
      targetText,
    };
  }

  // --- Semantic mode: accept same meaning, not exact words ---
  if (semanticMode && allowLlmReview) {
    const semanticPrompt = `أنت معلم لطيف ومُشجِّع للأطفال الصغار. قيِّم وصف الطالب للاختلاف في الصورة.
الوصف الصحيح للاختلاف: "${targetText}"
ما قاله الطالب فعلياً: "${transcription}"
قواعد التقييم الدلالي:
- لا يُشترط أن يقول الطالب نفس الكلمات بالضبط، بل يكفي أن يصف نفس المعنى والسياق.
- إذا كان المعنى هو نفسه أو قريب جداً → isGood:true, score:80-100.
- إذا ذكر الطالب عنصراً واحداً صحيحاً من الاختلاف لكنه ناقص → isGood:true, score:60-75.
- إذا كان المعنى مختلفاً تماماً أو غير متعلق بالاختلاف → isGood:false, score:20-40.
- إذا كان الكلام غير مفهوم أو بعيد تماماً → isGood:false, score:15-25.
فيدباك: جملة تشجيعية قصيرة جداً بالعربية الفصحى المبسطة (لطفل صغير).
أجب بـ JSON فقط: {"score":N,"isGood":B,"feedback":"..."}`;

    try {
      const reply = await chatCompletion({ userMessage: semanticPrompt, model: 'gpt-4o-mini', temperature: 0.2, maxTokens: 120 });
      const parsed = extractJson(reply);
      if (parsed && typeof parsed.score === 'number' && typeof parsed.isGood === 'boolean') {
        return {
          success: true,
          score: Math.min(100, Math.max(0, parsed.score)),
          isGood: parsed.isGood === true,
          feedback: parsed.feedback || 'أحسنت!',
          transcription,
          targetText,
        };
      }
    } catch {
      // fall through to the heuristic fallback below
    }

    const targetWords = normTarget.split(' ').filter((w) => w.length > 0);
    const transWords = normTranscription.split(' ').filter((w) => w.length > 0);
    const matched = targetWords.filter((tw) => transWords.some((tw2) => tw2.includes(tw) || tw.includes(tw2))).length;
    const ratio = targetWords.length > 0 ? matched / targetWords.length : 0;
    return {
      success: true,
      score: Math.round(ratio * 100),
      isGood: ratio >= 0.4,
      feedback: ratio >= 0.4 ? 'أحسنت! وصف جيد!' : 'حاول أن تصف الاختلاف بوضوح أكثر',
      transcription,
      targetText,
    };
  }

  // --- Single-letter / single-word exercise ---
  const targetStripped = normTarget.replace(/\s/g, '');
  if (targetStripped.length <= 2) {
    const ok = normTranscription.includes(normTarget) || normTranscription.includes(targetStripped.charAt(0));
    return { success: true, score: ok ? 100 : 25, isGood: ok, feedback: ok ? 'ممتاز!' : 'حاول مرة أخرى!', transcription, targetText };
  }

  // --- Exact match ---
  if (normTranscription === normTarget) {
    return { success: true, score: 100, isGood: true, feedback: 'ممتاز! نُطق رائع!', transcription, targetText };
  }

  const targetWords = toWords(targetText);
  const transWords = toWords(transcription);

  // --- Short phrase: lenient similarity ---
  const targetJoined = targetWords.join('');
  if (targetWords.length <= 2 && targetJoined.length <= 10) {
    const transJoined = transWords.join('');
    let bestSim = wordSimilarity(targetJoined, transJoined);
    for (const tw of transWords) {
      const sim = wordSimilarity(targetJoined, tw);
      if (sim > bestSim) bestSim = sim;
    }
    const fullSim = wordSimilarity(targetStripped, normTranscription.replace(/\s/g, ''));
    if (fullSim > bestSim) bestSim = fullSim;

    const simPct = Math.round(bestSim * 100);
    if (bestSim >= 0.6) {
      return {
        success: true,
        score: Math.max(60, simPct),
        isGood: true,
        feedback: bestSim >= 0.85 ? 'ممتاز! نُطق رائع! 🌟' : 'أحسنت! نُطق جيد! 👍',
        transcription,
        targetText,
      };
    }
    return { success: true, score: Math.max(15, simPct), isGood: false, feedback: 'حاول مرة أخرى بوضوح أكبر', transcription, targetText };
  }

  // --- Multi-word: ordered/unordered fuzzy word matching ---
  let orderedMatch = 0;
  let transIdx = 0;
  for (const tw of targetWords) {
    while (transIdx < transWords.length && !wordsMatch(tw, transWords[transIdx])) transIdx++;
    if (transIdx < transWords.length) {
      orderedMatch++;
      transIdx++;
    }
  }
  const unorderedMatch = targetWords.filter((tw) => transWords.some((tw2) => wordsMatch(tw, tw2))).length;

  const bestMatch = Math.max(orderedMatch, unorderedMatch);
  const wordRatio = targetWords.length > 0 ? bestMatch / targetWords.length : 0;
  const extraWords = Math.max(0, transWords.length - bestMatch);
  const extraRatio = targetWords.length > 0 ? extraWords / targetWords.length : 0;
  const mathScore = Math.round(Math.max(0, Math.min(100, wordRatio * 100 - extraRatio * 25)));

  if (wordRatio === 1.0 && extraWords <= 1) {
    return { success: true, score: 95, isGood: true, feedback: 'ممتاز! نُطق رائع! 🌟', transcription, targetText };
  }
  if (wordRatio >= 0.8 && extraWords <= 1) {
    return { success: true, score: 80, isGood: true, feedback: 'أحسنت! نُطق جيد! 👍', transcription, targetText };
  }
  if (wordRatio < 0.4) {
    return { success: true, score: Math.max(15, mathScore), isGood: false, feedback: 'حاول مرة أخرى بوضوح أكبر', transcription, targetText };
  }

  // --- Borderline (40%-80%): GPT as final strict reviewer ---
  const evaluationPrompt = `أنت معلم نطق صارم للأطفال الصغار. قيّم نطق الطفل للجملة.
الجملة المطلوبة: "${targetText}"
ما سمعه الميكروفون فعلياً: "${transcription}"
نسبة التطابق الحسابي: ${Math.round(wordRatio * 100)}%
قواعد صارمة جداً:
- الكلمات الجوهرية (الاسم، الفعل) يجب أن تكون صحيحة. أخطاء حروف الجر (في، على، ال) مقبولة جزئياً.
- isGood:true فقط إذا نطق الطفل أغلب الكلمات الجوهرية بشكل مفهوم وقريب من الصواب.
- إذا كانت الكلمات مختلفة تماماً أو غير مفهومة → isGood:false, score:20-35.
- إذا نطق نصف الكلمات فقط → isGood:false, score:40-55.
- إذا نطق أغلب الكلمات بشكل جيد → isGood:true, score:70-85.
فيدباك: جملة تشجيعية قصيرة جداً بالعربية الفصحى المبسطة (لطفل صغير).
أجب بـ JSON فقط: {"score":N,"isGood":B,"feedback":"..."}`;

  let evaluationResult = null;
  if (allowLlmReview) {
    try {
      const reply = await chatCompletion({ userMessage: evaluationPrompt, model: 'gpt-4o-mini', temperature: 0.1, maxTokens: 120 });
      const parsed = extractJson(reply);
      if (parsed && typeof parsed.score === 'number' && typeof parsed.isGood === 'boolean') {
        evaluationResult = parsed;
      }
    } catch {
      evaluationResult = null;
    }
  }

  if (!evaluationResult) {
    return {
      success: true,
      score: mathScore,
      isGood: mathScore >= 70,
      feedback: wordRatio >= 0.6 ? 'أحسنت! حاول تحسين النطق' : 'حاول مرة أخرى بوضوح أكبر',
      transcription,
      targetText,
    };
  }

  return {
    success: true,
    score: Math.min(100, Math.max(0, evaluationResult.score || 0)),
    isGood: evaluationResult.isGood === true,
    feedback: evaluationResult.feedback || (language === 'ar' ? 'أحسنت!' : 'Well done!'),
    transcription,
    targetText,
  };
}
