import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

import authRoutes from './routes/auth.routes.js';
import studentProfilesRoutes from './routes/studentProfiles.routes.js';
import wordReferencesRoutes from './routes/wordReferences.routes.js';
import uploadsRoutes from './routes/uploads.routes.js';
import adminRoutes from './routes/admin.routes.js';
import aiRoutes from './routes/ai.routes.js';
import careRoutes from './routes/care.routes.js';
import careExtendedRoutes from './routes/careExtended.routes.js';
import { requireAuth } from './middleware/auth.js';
import { careAiGate } from './middleware/careLearning.js';
import { pool } from './db.js';

export function createApp() {
  const app = express();

  if (config.nodeEnv === 'production') {
    app.set('trust proxy', 1);
  }
  app.use(helmet());
  app.use(
    cors({
      origin: config.corsOrigins,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '2mb' }));
  if (config.nodeEnv !== 'test') {
    app.use(morgan(config.nodeEnv === 'production' ? 'combined' : 'dev'));
  }

  // AI/audio endpoints do the expensive work (external API calls), so they
  // get a tighter limit than plain CRUD reads.
  const generalLimiter = rateLimit({ windowMs: 60_000, max: 120 });
  const aiLimiter = rateLimit({ windowMs: 60_000, max: 30 });
  app.use('/api', generalLimiter);
  app.use('/api/ai', aiLimiter);

  app.get('/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/ready', async (req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({
        status: 'ready',
        database: 'ok',
      });
    } catch (err) {
      console.error('[readiness] database check failed', err);

      res.status(503).json({
        status: 'not_ready',
        database: 'unavailable',
      });
    }
  });
  app.use('/api/auth', authRoutes);
  app.use('/api/student-profiles', studentProfilesRoutes);
  app.use('/api/word-references', wordReferencesRoutes);
  app.use('/api/uploads', uploadsRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/care', careRoutes);
  app.use('/api/care', careExtendedRoutes);
  app.use('/api/ai', requireAuth, careAiGate, aiRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
