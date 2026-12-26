import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { pool } from '../db.js';
import { config } from '../config.js';
import { optionalAuth } from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { badRequest, forbidden } from '../utils/AppError.js';
import { freeEvaluationAllowed, isFreeAnimalSpeech } from '../services/freeAnimalPolicy.js';
import { consumeFreeQuota } from '../services/freeAnimalQuota.js';
import { saveFreeAnimalEvaluation } from '../services/freeAnimalSpeechProgress.js';
import { resolveTtsCache } from '../services/freeTtsCachePolicy.js';
import { validRaedGreetingRequest, synthesizeRaedGreeting } from '../services/raedGreetingPolicy.js';
import {
  chatCompletion,
  visionCompletion,
  transcribeWithWhisper,
  ttsOpenAI
} from '../services/openai.service.js';
import { geminiGenerate, geminiInvoke, googleSpeechToText, googleTextToSpeech } from '../services/googleAI.service.js';
import { evaluateSpeech } from '../services/pronunciationScoring.service.js';
import {
  getCachedAudio,
  setCachedAudio,
} from '../services/audioCache.service.js';
import { uploadBuffer, downloadBuffer } from '../services/storage.service.js';
import { geminiTextToSpeech } from '../services/geminiTts.service.js';
import { buildUnifiedSpeechEvaluation } from '../services/aiEvaluation.service.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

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

async function fileUrlToGeminiImage(fileUrl) {
  if (!fileUrl || typeof fileUrl !== 'string') {
    throw badRequest('Invalid file URL');
  }

  // Data URL
  if (fileUrl.startsWith('data:')) {
    const match = fileUrl.match(/^data:(.+?);base64,(.+)$/);

    if (!match) {
      throw badRequest('Invalid data URL');
    }

    return {
      mimeType: match[1],
      data: match[2],
    };
  }

  const privateBucketPrefix =
    `https://storage.googleapis.com/${config.gcsBucketName}/`;

  // File from our private GCS bucket
  if (fileUrl.startsWith(privateBucketPrefix)) {
    const buffer = await downloadBuffer(fileUrl);

    const lowerUrl = fileUrl.toLowerCase();

    let mimeType = 'application/octet-stream';

    if (lowerUrl.endsWith('.png')) {
      mimeType = 'image/png';
    } else if (
      lowerUrl.endsWith('.jpg') ||
      lowerUrl.endsWith('.jpeg')
    ) {
      mimeType = 'image/jpeg';
    } else if (lowerUrl.endsWith('.webp')) {
      mimeType = 'image/webp';
    } else if (lowerUrl.endsWith('.gif')) {
      mimeType = 'image/gif';
    }

    return {
      mimeType,
      data: buffer.toString('base64'),
    };
  }

  // Legacy/public Google Cloud Storage images
  if (!fileUrl.startsWith('https://storage.googleapis.com/')) {
    throw badRequest('Unsupported external file URL');
  }

  const response = await fetch(fileUrl);

  if (!response.ok) {
    throw badRequest('Failed to fetch external file');
  }

  const contentType =
    response.headers.get('content-type') || 'application/octet-stream';

  const buffer = Buffer.from(await response.arrayBuffer());

  return {
    mimeType: contentType,
    data: buffer.toString('base64'),
  };
}

// =====================================================================
// 1) POST /api/ai/chat  — mirrors aiResponseGPT
// =====================================================================
router.post(
  '/chat',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const { message } = z.object({ message: z.string().min(1) }).parse(req.body);

    const systemPrompt = `أنت معلم نطق عربي محترف للأطفال من عمر 4-7 سنوات.

عند عرض أي صورة أو كلمة - اتبع الخطوات التالية:

1. قل اسم الشيء 3 إلى 5 مرات
2. في المرتين الأخيرتين - قل الكلمة ببطء شديد
3. اطلب من الطفل التكرار
4. عند تقييم النطق: امدح إذا كان جيداً، وشجّع بلطف إذا احتاج تحسيناً.

ممنوع: اضغط لتسمع، كلمات مبالغة مثل صاروخ أسطورة يا نجم`;

    const reply = await chatCompletion({ systemPrompt, userMessage: message, model: 'gpt-4o', temperature: 0.3, maxTokens: 500 });
    res.json({ success: true, reply });
  })
);

// =====================================================================
// 1.5) POST /api/ai/invoke-llm — replacement for Base44 InvokeLLM
//    Supports:
//    - prompt only
//    - prompt + image URLs
//    - structured JSON output via response_json_schema
// =====================================================================
router.post(
  '/invoke-llm',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const {
      prompt,
      file_urls = [],
      response_json_schema = null,
      temperature = 0.2,
      max_tokens = 800,
      model, // accepted for compatibility, ignored
    } = z.object({
      prompt: z.string().min(1),
      file_urls: z.array(z.string()).optional(),
      response_json_schema: z.any().optional().nullable(),
      temperature: z.number().optional(),
      max_tokens: z.number().int().positive().optional(),
      model: z.string().optional(),
    }).parse(req.body);

    const images = [];
    for (const fileUrl of file_urls) {
      images.push(await fileUrlToGeminiImage(fileUrl));
    }

    let result;

    if (images.length > 0) {
      const text = await visionCompletion({
        prompt,
        images,
        model: 'gpt-4o',
        temperature,
        maxTokens: max_tokens,
        responseJsonSchema: response_json_schema,
      });

      result = response_json_schema
        ? extractJson(text)
        : text;

      if (response_json_schema && !result) {
        throw badRequest('Invalid JSON response from OpenAI Vision');
      }
    } else {
      result = await geminiInvoke({
        prompt,
        images: [],
        responseJsonSchema: response_json_schema,
        temperature,
        maxOutputTokens: max_tokens,
      });
    }
    res.json({
      success: true,
      result,
    });
  })
);

// =====================================================================
// 2) POST /api/ai/evaluate-pronunciation — mirrors evaluatePronunciation (Gemini)
// =====================================================================
router.post(
  '/evaluate-pronunciation',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const { transcript, expectedText } = z
      .object({ transcript: z.string().min(1), expectedText: z.string().optional() })
      .parse(req.body);

    const prompt = expectedText
      ? `أنت مدرب نطق محترف للأطفال متخصص في تحليل النطق حرف بحرف.

الكلمة المطلوبة: "${expectedText}"
ما قاله الطالب: "${transcript}"

قارن حرف بحرف واحسب نسبة التشابه الصوتي (يجب أن تكون 90%+ للنجاح).

أرجع JSON بهذا الشكل فقط:
{
  "correctedText": "${expectedText}",
  "score": 7,
  "similarityPercentage": 85,
  "missingLetters": ["ف"],
  "incorrectLetters": [{"letter": "س", "shouldBe": "ث", "position": 2}],
  "incorrectWords": [{"word": "كلمة", "issue": "شرح"}]
}`
      : `أنت مدرب نطق محترف للأطفال. الطالب قال: "${transcript}"

قيّم كلامه وأرجع JSON:
{
  "correctedText": "الصحيح",
  "score": 7,
  "incorrectWords": [{"word": "كلمة", "issue": "شرح"}]
}`;

    const text = await geminiGenerate(prompt, { temperature: 0.4, maxOutputTokens: 500 });
    const evaluation = extractJson(text);
    if (!evaluation) throw badRequest('Invalid response format from AI');

    res.json({
      success: true,
      correctedText: evaluation.correctedText || transcript,
      score: evaluation.score || 5,
      similarityPercentage: evaluation.similarityPercentage || 0,
      missingLetters: evaluation.missingLetters || [],
      incorrectLetters: evaluation.incorrectLetters || [],
      incorrectWords: evaluation.incorrectWords || [],
    });
  })
);

// =====================================================================
// 3) POST /api/ai/evaluate-speech — mirrors evaluateSpeechWhisper
//    multipart/form-data: field "audio" (the recording) + targetText,
//    language, semanticMode fields.
// =====================================================================
router.post(
  '/evaluate-speech',
  optionalAuth,
  upload.single('audio'),
  asyncHandler(async (req, res) => {
    if (req.freeAnimalAccess && !freeEvaluationAllowed(req.body, req.file)) {
      throw forbidden('التقييم المجاني متاح لنطق كلمات الحيوانات فقط');
    }
    if (req.freeAnimalAccess && !await consumeFreeQuota(req.user.id, 'evaluation', pool)) {
      return res.status(429).json({ success: false, error: 'وصلت للحد اليومي للتقييم المجاني أو لم يتم تفعيله بعد' });
    }
    if (!req.file) throw badRequest('No audio file provided (expected multipart field "audio")');
    const targetText = req.body.targetText;
    if (!targetText) throw badRequest('targetText is required');
    const language = req.body.language === 'en' ? 'en' : 'ar';
    const semanticMode = req.body.semanticMode === 'true' || req.body.semanticMode === true;

    const result = await evaluateSpeech(
      req.file.buffer,
      req.file.mimetype || 'audio/webm',
      targetText,
      {
        language,
        semanticMode,
        allowLlmReview: !req.freeAnimalAccess,
      }
    );

    const unifiedResult =
      buildUnifiedSpeechEvaluation(
        result,
        {
          language,
          semanticMode,
        }
      );

    if (req.freeAnimalAccess && req.freeAnimalStudentId && unifiedResult.success === true) {
      // The submitted audio has actually been evaluated by the server.
      // Keep the result available if a database problem prevents the reward.
      try {
        unifiedResult.free_progress = await saveFreeAnimalEvaluation(
          req.user, req.freeAnimalStudentId, targetText, unifiedResult
        ) || { saved: false, awarded_points: 0 };
      } catch (error) {
        console.error('Free speech progress save failed:', error.message);
        unifiedResult.free_progress = { saved: false, awarded_points: 0 };
      }
    }
    res.json(unifiedResult);
  })
);

// =====================================================================
// 4) POST /api/ai/speech-to-text — mirrors speechToText (Google STT)
// =====================================================================
router.post(
  '/speech-to-text',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const { audioBase64 } = z.object({ audioBase64: z.string().min(1) }).parse(req.body);
    const transcript = await googleSpeechToText(audioBase64);
    res.json({ success: true, transcript });
  })
);

// =====================================================================
// 5) POST /api/ai/speech-to-text-gpt — mirrors speechToTextGPT (Whisper)
// =====================================================================
router.post(
  '/speech-to-text-gpt',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const { audio } = z.object({ audio: z.string().min(1) }).parse(req.body);
    const base64Data = audio.includes(',') ? audio.split(',')[1] : audio;
    const buffer = Buffer.from(base64Data, 'base64');
    const transcript = await transcribeWithWhisper(buffer, { filename: 'audio.webm', mimeType: 'audio/webm' });
    res.json({ success: true, transcript });
  })
);

// =====================================================================
// 6) POST /api/ai/text-to-speech — mirrors textToSpeech (Google TTS)
// =====================================================================
router.post(
  '/text-to-speech',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const { text } = z.object({ text: z.string().min(1) }).parse(req.body);
    const audioBase64 = await googleTextToSpeech(text);
    res.json({ success: true, audioBase64 });
  })
);

// =====================================================================
// 7) POST /api/ai/text-to-speech-openai — mirrors textToSpeechOpenAI
//    (gpt-4o-mini-tts with cache, keyed like the original __v5gpt__ prefix)
// =====================================================================
router.post(
  '/text-to-speech-openai',
  optionalAuth,
  asyncHandler(async (req, res) => {
    // The limited robot can select only a predefined page greeting.
    // The gate has already checked the explicit student header and free scope.
    if (req.body && Object.hasOwn(req.body, 'greetingPage')) {
      if (!req.freeAnimalAccess || !req.freeAnimalStudentId) {
        throw forbidden('الترحيب المخصص متاح للملف المجاني المصرح به فقط');
      }
      if (!validRaedGreetingRequest(req.body)) {
        throw badRequest('تعليمات الترحيب غير صحيحة');
      }
      res.set('Cache-Control', 'private, no-store');
      const { rows } = await pool.query(
        'SELECT child_name FROM student_profiles WHERE id=$1 AND user_id=$2',
        [req.freeAnimalStudentId, req.user.id],
      );
      if (!rows[0]) throw forbidden('ملف الطفل غير متاح لحسابك');
      const greeting = await synthesizeRaedGreeting({
        page: req.body.greetingPage,
        childName: rows[0].child_name,
        consumeQuota: () => consumeFreeQuota(req.user.id, 'tts', pool),
        tts: ttsOpenAI,
      });
      if (!greeting) {
        return res.status(429).json({ success: false, error: 'وصلت للحد اليومي للصوت المجاني أو لم يتم تفعيله بعد' });
      }
      return res.json(greeting);
    }

    const { text, language = 'ar', slow = false } = z
      .object({ text: z.string().min(1), language: z.string().optional(), slow: z.boolean().optional() })
      .parse(req.body);

    if (req.freeAnimalAccess && (language !== 'ar' || slow || !isFreeAnimalSpeech(text))) {
      throw forbidden('الصوت المجاني متاح لكلمات الحيوانات والتعليمات المسموحة فقط');
    }
    const cacheKey = slow ? `__v5gpt_slow__${text}` : `__v5gpt__${text}`;
    const { cached, allowed } = await resolveTtsCache({
      getCached: () => getCachedAudio(cacheKey, language),
      free: req.freeAnimalAccess,
      consumeQuota: () => consumeFreeQuota(req.user.id, 'tts', pool),
    });
    if (!allowed) {
      return res.status(429).json({ success: false, error: 'وصلت للحد اليومي للصوت المجاني أو لم يتم تفعيله بعد' });
    }

    if (cached) {
      const cachedBuffer = await downloadBuffer(cached);
      const audioUrl = `data:audio/mpeg;base64,${cachedBuffer.toString('base64')}`;

      return res.json({
        success: true,
        audioUrl,
        cached: true,
      });
    }

    const audioBuffer = await ttsOpenAI(text, { slow });

    const storageReference = await uploadBuffer(
      audioBuffer,
      'audio/mpeg',
      'mp3',
      'tts'
    );

    setCachedAudio(cacheKey, language, storageReference).catch((e) =>
      console.error('TTS cache write failed:', e.message)
    );

    const audioUrl = `data:audio/mpeg;base64,${audioBuffer.toString('base64')}`;

    res.json({
      success: true,
      audioUrl,
      cached: false,
    });
  })
);
// =====================================================================
// Gemini TTS
// =====================================================================
router.post(
  '/text-to-speech-gemini',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const {
      text,
      language = 'ar',
      slow = false,
    } = z
      .object({
        text: z.string().min(1),
        language: z.enum(['ar', 'en']).optional(),
        slow: z.boolean().optional(),
      })
      .parse(req.body);

    const model = config.aiModels.geminiTts;
    const voice = config.geminiTtsVoice;

    const cacheKey = buildAudioCacheKey({
      provider: 'gemini',
      model,
      voice,
      mode: slow ? 'slow' : 'normal',
      version: 'v1',
      text,
    });

    const cached = await getCachedAudio(
      cacheKey,
      language
    );

    if (cached) {
      const cachedBuffer =
        await downloadBuffer(cached);

      const audioUrl =
        `data:audio/wav;base64,${cachedBuffer.toString('base64')}`;

      return res.json({
        success: true,
        audioUrl,
        cached: true,
        provider: 'gemini',
        model,
        voice,
      });
    }

    const result = await geminiTextToSpeech(
      text,
      {
        slow,
        voice,
        model,
      }
    );

    const storageReference =
      await uploadBuffer(
        result.buffer,
        result.mimeType,
        result.extension,
        'tts'
      );

    await setCachedAudio(
      cacheKey,
      language,
      storageReference
    );

    const audioUrl =
      `data:${result.mimeType};base64,${result.buffer.toString('base64')}`;

    res.json({
      success: true,
      audioUrl,
      cached: false,
      provider: 'gemini',
      model: result.model,
      voice: result.voice,
    });
  })
);
// =====================================================================
// 8) POST /api/ai/play-word — mirrors playWordWithCache (Google TTS + cache)
// =====================================================================
router.post(
  '/play-word',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const { text, language = 'ar' } = z.object({ text: z.string().min(1), language: z.string().optional() }).parse(req.body);
    if (req.freeAnimalAccess && (language !== 'ar' || !isFreeAnimalSpeech(text))) {
      throw forbidden('الصوت المجاني متاح لكلمات الحيوانات والتعليمات المسموحة فقط');
    }
    const { cached, allowed } = await resolveTtsCache({
      getCached: () => getCachedAudio(text, language),
      free: req.freeAnimalAccess,
      consumeQuota: () => consumeFreeQuota(req.user.id, 'tts', pool),
    });
    if (!allowed) {
      return res.status(429).json({ success: false, error: 'وصلت للحد اليومي للصوت المجاني أو لم يتم تفعيله بعد' });
    }

    if (cached) {
      const cachedBuffer = await downloadBuffer(cached);
      const fileUrl = `data:audio/mpeg;base64,${cachedBuffer.toString('base64')}`;

      return res.json({
        success: true,
        file_url: fileUrl,
        cached: true,
      });
    }

    const voiceName =
      language === 'ar' ? 'ar-XA-Wavenet-C' : 'en-US-Wavenet-F';

    const languageCode =
      language === 'ar' ? 'ar-XA' : 'en-US';

    const audioBase64 = await googleTextToSpeech(text, {
      languageCode,
      voiceName,
    });

    const audioBuffer = Buffer.from(audioBase64, 'base64');

    const storageReference = await uploadBuffer(
      audioBuffer,
      'audio/mpeg',
      'mp3',
      'tts'
    );

    await setCachedAudio(text, language, storageReference);

    const fileUrl =
      `data:audio/mpeg;base64,${audioBuffer.toString('base64')}`;

    res.json({
      success: true,
      file_url: fileUrl,
      cached: false,
    });
  })
);

// =====================================================================
// 9) POST /api/ai/teacher — mirrors teacherAI
// =====================================================================
router.post(
  '/teacher',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const { message, word } = z.object({ message: z.string().min(1), word: z.string().optional() }).parse(req.body);

    let wordContext = '';
    if (word) {
      const { rows } = await pool.query('SELECT * FROM word_references WHERE word_text = $1 LIMIT 1', [word]);
      if (rows[0]) {
        const ref = rows[0];
        wordContext = `\n\nمعلومات الكلمة: ${ref.word_text} - التصنيف: ${ref.category} - المستوى: ${ref.difficulty || 'عادي'}`;
      }
    }

    const systemPrompt = `أنت معلم لغة عربية محترف ومتخصص في علاج النطق للأطفال من 4-7 سنوات. تتحدث بشكل طبيعي وودود مثل المعلم البشري تماماً.

أسلوبك في الكلام:
- تكلم دائماً بصيغة المخاطب المباشر للطفل
- استخدم لغة بسيطة وواضحة ومشجعة
- اشرح القواعد اللغوية (مفرد/مثنى/جمع، مذكر/مؤنث) بأمثلة من حياة الطفل
- تحدث بحماس وود، ولا تترك الطفل بدون توضيح كامل

ممنوع: "اضغط لتسمع"، "صاروخ، أسطورة، يا نجم"، الردود القصيرة${wordContext}`;

    const reply = await chatCompletion({ systemPrompt, userMessage: message, model: 'gpt-4o', temperature: 0.7, maxTokens: 800 });
    res.json({ success: true, reply });
  })
);

// =====================================================================
// 10) POST /api/ai/word-teacher — mirrors wordTeacher (two-phase: teach / evaluate_feedback)
// =====================================================================
router.post(
  '/word-teacher',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const { action, word, transcription, targetText, score, childName } = z
      .object({
        action: z.enum(['teach', 'evaluate_feedback']),
        word: z.string().optional(),
        category: z.string().optional(),
        transcription: z.string().optional(),
        targetText: z.string().optional(),
        score: z.number().optional(),
        childName: z.string().optional(),
      })
      .parse(req.body);

    const nameGreeting = childName || 'يا بطل';

    let skillsContext = '';
    if (word) {
      const { rows } = await pool.query('SELECT * FROM word_references WHERE word_text = $1', [word]);
      skillsContext = rows.map((r) => `- ${r.category}: الإجابة الصحيحة "${r.difficulty}"`).join('\n');
    }

    let systemPrompt;
    let userPrompt;

    if (action === 'teach') {
      systemPrompt = `أنت معلم نطق للأطفال. تتكلم بوضوح شديد وببساطة. الهدف الوحيد: تكرار الكلمة وشرح بسيط جداً.`;
      userPrompt = `${nameGreeting}! الكلمة اليوم هي: "${word}"
اشرح بجملة واحدة فقط ما معنى الكلمة (في سطر واحد).
ثم قل: "الآن سأقول الكلمة 5 مرات، استمع وكرر معي"
فقط 2-3 جمل كحد أقصى.`;
    } else {
      const isGood = (score ?? 0) >= 70;
      systemPrompt = `أنت معلم لغة عربية متخصص في علاج النطق للأطفال من 4-7 سنوات.
تعطي تغذية راجعة واضحة ومشجعة وقصيرة. ردودك لا تزيد عن 4-5 جمل.`;
      userPrompt = `الكلمة المطلوبة: "${targetText}"
ما قاله الطفل: "${transcription}"
النتيجة: ${score}/100
${skillsContext ? `المهارات اللغوية:\n${skillsContext}` : ''}
اسم الطفل للمخاطبة: "${nameGreeting}"

${isGood
          ? `الطفل نجح! ابدأ بمخاطبته باسمه ثم امدحه بحماس واذكر شيئاً واحداً مميزاً عن الكلمة.`
          : `الطفل يحتاج تحسين. ابدأ بمخاطبته باسمه ثم شجعه، وضّح ما الخطأ بالضبط، وكيف ينطقها صح بخطوة واحدة بسيطة.`
        }`;
    }

    const reply = await chatCompletion({ systemPrompt, userMessage: userPrompt, model: 'gpt-4o', temperature: 0.7, maxTokens: 300 });
    res.json({ success: true, reply });
  })
);

export default router;
