import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError, NotFoundError } from '@signalpipe/shared';
import type { Logger } from 'pino';

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new NotFoundError('Route', `${req.method} ${req.path}`));
};

export function createErrorHandler(logger: Logger, isProduction: boolean): ErrorRequestHandler {
  return (err: unknown, req, res, _next) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
          requestId: req.requestId,
        },
      });
      return;
    }

    // Handle malformed JSON bodies from express.json() cleanly as 400.
    if (err instanceof SyntaxError && 'status' in err && err.status === 400) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Malformed JSON request body',
          requestId: req.requestId,
        },
      });
      return;
    }

    logger.error({ err, requestId: req.requestId }, 'Unhandled error');
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: isProduction
          ? 'An unexpected internal error occurred'
          : err instanceof Error
            ? err.message
            : 'Unknown error',
        requestId: req.requestId,
      },
    });
  };
}
