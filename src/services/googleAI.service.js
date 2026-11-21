import { config } from '../config.js';
import { AppError } from '../utils/AppError.js';
import { GoogleAuth } from 'google-auth-library';

function requireKey() {
  if (!config.googleApiKey) throw new AppError('GOOGLE_API_KEY not configured', 500);
  return config.googleApiKey;
}


let googleAuthClient = null;

async function getGoogleAuthClient() {
  if (!googleAuthClient) {
    const auth = new GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/cloud-platform'],
    });

    googleAuthClient = await auth.getClient();
  }

  return googleAuthClient;
}

/** Mirrors evaluatePronunciation's Gemini call. Returns the raw model text (caller extracts JSON). */
export async function geminiGenerate(
  prompt,
  {
    model = config.aiModels.geminiGeneral,
    temperature = 0.4,
    maxOutputTokens = 500,
  } = {}
) {
  const apiKey = requireKey();

  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
    throw new AppError('Prompt is required', 400);
  }

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: prompt.trim(),
              },
            ],
          },
        ],
        generationConfig: {
          temperature,
          maxOutputTokens,
        },
      }),
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new AppError(
      data.error?.message || 'Gemini API error',
      502
    );
  }

  return (
    data.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || '')
      .join('')
      .trim() || ''
  );
}

export async function geminiInvoke({
  prompt,
  images = [],
  responseJsonSchema = null,
  model = config.aiModels.geminiGeneral,
  temperature = 0.2,
  maxOutputTokens = 800,
} = {}) {
  const apiKey = requireKey();

  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
    throw new AppError('Prompt is required', 400);
  }

  const parts = [{ text: prompt.trim() }];

  for (const image of images) {
    if (!image?.data || !image?.mimeType) continue;

    parts.push({
      inlineData: {
        mimeType: image.mimeType,
        data: image.data,
      },
    });
  }

  const generationConfig = {
    temperature,
    maxOutputTokens,
  };

  if (responseJsonSchema) {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = responseJsonSchema;
  }

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts,
        },
      ],
      generationConfig,
    }),
  }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new AppError(
      data.error?.message || 'Gemini API error',
      502
    );
  }

  const text =
    data.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || '')
      .join('')
      .trim() || '';

  if (!text) {
    throw new AppError('Gemini returned an empty response', 502);
  }

  if (responseJsonSchema) {
    try {
      return JSON.parse(text);
    } catch {
      throw new AppError('Gemini returned invalid JSON', 502);
    }
  }

  return text;
}

/** Mirrors speechToText (Google Cloud Speech-to-Text v1, WEBM_OPUS / ar-SA). */
export async function googleSpeechToText(audioBase64) {
  const client = await getGoogleAuthClient();

  try {
    const response = await client.request({
      url: 'https://speech.googleapis.com/v1/speech:recognize',
      method: 'POST',
      data: {
        config: {
          encoding: 'WEBM_OPUS',
          sampleRateHertz: 48000,
          languageCode: 'ar-SA',
          enableAutomaticPunctuation: false,
          model: 'latest_short',
          useEnhanced: true,
          enableWordConfidence: true,
          maxAlternatives: 1,
        },
        audio: {
          content: audioBase64,
        },
      },
    });

    const data = response.data;

    if (!data.results?.length) {
      throw new AppError('No speech detected in audio', 422);
    }

    return data.results
      .map((r) => r.alternatives?.[0]?.transcript || '')
      .join(' ')
      .trim();
  } catch (error) {
    if (error instanceof AppError) throw error;

    throw new AppError(
      error.response?.data?.error?.message ||
      error.message ||
      'Speech recognition failed',
      502
    );
  }
}

/** Mirrors textToSpeech (Google Cloud Text-to-Speech, ar-XA-Wavenet-A). Returns base64 mp3. */
export async function googleTextToSpeech(
  text,
  {
    languageCode = 'ar-XA',
    voiceName = 'ar-XA-Wavenet-A',
  } = {}
) {
  const client = await getGoogleAuthClient();

  try {
    const response = await client.request({
      url: 'https://texttospeech.googleapis.com/v1/text:synthesize',
      method: 'POST',
      data: {
        input: {
          text,
        },
        voice: {
          languageCode,
          name: voiceName,
        },
        audioConfig: {
          audioEncoding: 'MP3',
          pitch: 0,
          speakingRate: 0.9,
        },
      },
    });

    const audioContent = response.data?.audioContent;

    if (!audioContent) {
      throw new AppError('Google Text-to-Speech returned no audio', 502);
    }

    return audioContent;
  } catch (error) {
    if (error instanceof AppError) throw error;

    throw new AppError(
      error.response?.data?.error?.message ||
      error.message ||
      'Text-to-Speech API error',
      502
    );
  }
}
