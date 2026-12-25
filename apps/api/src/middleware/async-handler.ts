import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Wraps async Express 4 route handlers so rejected promises always flow
 * to the centralized error handler instead of causing unhandled rejections.
 */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res, next).catch(next);
  };
}
