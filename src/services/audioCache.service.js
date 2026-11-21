import { pool } from '../db.js';

export function buildAudioCacheKey({
  provider,
  model,
  voice = 'default',
  mode = 'normal',
  version = 'v1',
  text,
}) {
  if (!provider) {
    throw new Error('Audio cache provider is required');
  }

  if (!model) {
    throw new Error('Audio cache model is required');
  }

  if (!text || typeof text !== 'string') {
    throw new Error('Audio cache text is required');
  }

  return `__tts__${version}__${provider}__${model}__${voice}__${mode}__${text}`;
}

export async function getCachedAudio(text, language) {
  const { rows } = await pool.query(
    'SELECT file_url FROM audio_cache WHERE text = $1 AND language = $2',
    [text, language]
  );

  return rows[0]?.file_url ?? null;
}

export async function setCachedAudio(text, language, fileUrl) {
  await pool.query(
    `INSERT INTO audio_cache (text, language, file_url)
     VALUES ($1, $2, $3)
     ON CONFLICT (text, language)
     DO UPDATE SET file_url = EXCLUDED.file_url`,
    [text, language, fileUrl]
  );
}