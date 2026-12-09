import 'dotenv/config';

function requireEnv(name, { optional = false } = {}) {
  const value = process.env[name];

  if (!value && !optional) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(`[config] Required environment variable is missing: ${name}`);
    }

    console.warn(`[config] Warning: ${name} is not set.`);
  }

  return value;
}
const nodeEnv = process.env.NODE_ENV || 'development';

const databaseUrl = process.env.DATABASE_URL || null;
if (nodeEnv === 'production' && !process.env.CORS_ORIGINS) {
  throw new Error(
    '[config] CORS_ORIGINS is required in production.'
  );
}
const dbUnixSocket = process.env.INSTANCE_UNIX_SOCKET || null;
const dbUser = process.env.DB_USER || null;
const dbPassword = process.env.DB_PASS || null;
const dbName = process.env.DB_NAME || null;

const databaseSsl = ['true', '1', 'yes'].includes(
  String(process.env.DB_SSL || '').toLowerCase()
);

if (nodeEnv === 'production') {
  const hasDatabaseUrl = Boolean(databaseUrl);

  const hasCloudSqlConfig = Boolean(
    dbUnixSocket &&
    dbUser &&
    dbPassword &&
    dbName
  );

  if (!hasDatabaseUrl && !hasCloudSqlConfig) {
    throw new Error(
      '[config] Database configuration is missing. ' +
      'Provide DATABASE_URL or INSTANCE_UNIX_SOCKET + DB_USER + DB_PASS + DB_NAME.'
    );
  }
}
export const config = {
  port: Number(process.env.PORT) || 8080,
  nodeEnv,

  corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  databaseUrl,
  databaseSsl,

  dbUnixSocket,
  dbUser,
  dbPassword,
  dbName,
  firebaseProjectId: requireEnv('FIREBASE_PROJECT_ID', { optional: true }),

  openaiApiKey: requireEnv('OPENAI_API_KEY', { optional: true }),
  googleApiKey: requireEnv('GOOGLE_API_KEY', { optional: true }),

  aiModels: {
    geminiGeneral:
      process.env.GEMINI_GENERAL_MODEL ||
      'gemini-3.6-flash',

    geminiText:
      process.env.GEMINI_TEXT_MODEL ||
      'gemini-3.5-flash-lite',

    geminiTranscribe:
      process.env.GEMINI_TRANSCRIBE_MODEL ||
      'gemini-3.5-transcribe',

    geminiTts:
      process.env.GEMINI_TTS_MODEL ||
      'gemini-3.8-flash-lite-tts',

    geminiLive:
      process.env.GEMINI_LIVE_MODEL ||
      'gemini-3.8-live',
  },

  geminiTtsVoice:
    process.env.GEMINI_TTS_VOICE ||
    'Kore',

  gcsBucketName: requireEnv('GCS_BUCKET_NAME', { optional: true }),
  gcsPublicBaseUrl: process.env.GCS_PUBLIC_BASE_URL || null,

  bootstrapAdminEmails: (process.env.BOOTSTRAP_ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
};