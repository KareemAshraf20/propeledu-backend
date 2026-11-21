export class AppError extends Error {
  constructor(message, statusCode = 400, details = undefined) {
    super(message);
    this.statusCode = statusCode;
    this.details = details;
  }
}

export const notFound = (what = 'Resource') => new AppError(`${what} not found`, 404);
export const forbidden = (message = 'Forbidden') => new AppError(message, 403);
export const unauthorized = (message = 'Unauthorized') => new AppError(message, 401);
export const badRequest = (message, details) => new AppError(message, 400, details);
