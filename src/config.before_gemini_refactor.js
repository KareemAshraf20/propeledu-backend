import 'dotenv/config';

function requireEnv(name, { optional = false } = {}) {
  const value = process.env[name];
  if (!value && !optional) {
    console.warn(`[config] Warning: ${name} is not set.`);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT) || 8080,
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  databaseUrl: requireEnv('DATABASE_URL'),

  firebaseProjectId: requireEnv('FIREBASE_PROJECT_ID', { optional: true }),

  openaiApiKey: requireEnv('OPENAI_API_KEY', { optional: true }),
  googleApiKey: requireEnv('GOOGLE_API_KEY', { optional: true }),

  gcsBucketName: requireEnv('GCS_BUCKET_NAME', { optional: true }),
  gcsPublicBaseUrl: process.env.GCS_PUBLIC_BASE_URL || null,

  bootstrapAdminEmails: (process.env.BOOTSTRAP_ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
};
