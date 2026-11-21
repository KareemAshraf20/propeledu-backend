import { config } from '../config.js';
import { AppError } from '../utils/AppError.js';

function requireKey() {
  if (!config.openaiApiKey) throw new AppError('OPENAI_API_KEY not configured', 500);
  return config.openaiApiKey;
}

/** Chat completion, mirrors Base44's aiResponseGPT / teacherAI / wordTeacher functions. */
export async function chatCompletion({ systemPrompt, userMessage, model = 'gpt-4o', temperature = 0.7, maxTokens = 500 }) {
  const apiKey = requireKey();
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages: [
        ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
        { role: 'user', content: userMessage },
      ],
      temperature,
      max_tokens: maxTokens,
    }),
  });
  const data = await response.json();
  if (!response.ok) throw new AppError(data.error?.message || 'OpenAI API error', 502);
  return data.choices[0]?.message?.content || '';
}

/** Vision completion for image-based activities such as number writing evaluation. */
export async function visionCompletion({
  prompt,
  images = [],
  model = 'gpt-4o',
  temperature = 0.2,
  maxTokens = 800,
  responseJsonSchema = null,
}) {
  const apiKey = requireKey();

  const content = [
    {
      type: 'text',
      text: prompt,
    },
    ...images.map((image) => ({
      type: 'image_url',
      image_url: {
        url: `data:${image.mimeType};base64,${image.data}`,
        detail: 'low',
      },
    })),
  ];

  const body = {
    model,
    messages: [
      {
        role: 'user',
        content,
      },
    ],
    temperature,
    max_tokens: maxTokens,
  };

  if (responseJsonSchema) {
    body.response_format = {
      type: 'json_schema',
      json_schema: {
        name: 'invoke_llm_result',
        strict: false,
        schema: responseJsonSchema,
      },
    };
  }

  const response = await fetch(
    'https://api.openai.com/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new AppError(
      data.error?.message || 'OpenAI Vision API error',
      502
    );
  }

  return data.choices?.[0]?.message?.content || '';
}
/** Transcribes an audio buffer using Whisper. Mirrors speechToTextGPT / the Whisper step of evaluateSpeechWhisper. */
export async function transcribeWithWhisper(buffer, { filename = 'audio.webm', mimeType = 'audio/webm', language } = {}) {
  const apiKey = requireKey();
  const formData = new FormData();
  formData.append('file', new Blob([buffer], { type: mimeType }), filename);
  formData.append('model', 'gpt-transcribe');

  if (language) {
    formData.append('languages[]', language);
  }
  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: formData,
  });
  if (!response.ok) {
    const errorText = await response.text();
    throw new AppError(`Whisper API failed: ${errorText}`, 502);
  }
  const data = await response.json();
  return (data.text || '').trim();
}

/** Text-to-speech via gpt-4o-mini-tts. Mirrors textToSpeechOpenAI. Returns a Buffer of mp3 audio. */
export async function ttsOpenAI(text, { slow = false } = {}) {
  const apiKey = requireKey();
  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-4o-mini-tts',
      voice: 'alloy',
      input: text,
      speed: slow ? 0.8 : 1.0,
      response_format: 'mp3',
      instructions:
        'You are an Arabic speech tutor for children. Speak ONLY in Arabic — Modern Standard Arabic (Fusha). ' +
        'NEVER use any English words, letters, or language at any point. If the text contains non-Arabic words, ' +
        'pronounce them with Arabic phonetics only. Do not add any extra words. ' +
        'انطق النص بالعربية الفصحى فقط ولا تستخدم الإنجليزية إطلاقاً.',
    }),
  });
  if (!response.ok) {
    const errorText = await response.text();
    throw new AppError(`OpenAI TTS error: ${errorText}`, 502);
  }
  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}
