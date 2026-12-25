import type { RequestHandler } from 'express';
import { ValidationError } from '@signalpipe/shared';
import type { ZodTypeAny } from 'zod';

type RequestSegment = 'body' | 'params' | 'query';

/**
 * Validates and replaces a request segment (`body`, `params`, or `query`) with Zod's
 * parsed & stripped output so downstream handlers only see trusted, typed data.
 */
export function validateRequest(segment: RequestSegment, schema: ZodTypeAny): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req[segment]);
    if (!result.success) {
      next(
        new ValidationError(`Invalid request ${segment}`, {
          issues: result.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        }),
      );
      return;
    }
    req[segment] = result.data;
    next();
  };
}
