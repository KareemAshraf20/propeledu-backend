import { AppError } from '../utils/AppError.js';

export function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      success: false,
      error: err.message,
      details: err.details,
    });
  }

  // Postgres unique-violation / FK-violation etc. -> readable 409 instead of 500 leak.
  if (err.code === '23505') {
    return res.status(409).json({ success: false, error: 'Duplicate record' });
  }
  if (err.code === '23503') {
    return res.status(409).json({ success: false, error: 'Related record not found' });
  }

  console.error('[unhandled error]', err);
  return res.status(500).json({ success: false, error: 'Internal server error' });
}

export function notFoundHandler(req, res) {
  res.status(404).json({ success: false, error: `No route: ${req.method} ${req.originalUrl}` });
}
