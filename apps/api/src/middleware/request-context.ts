import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';

export interface AuthenticatedTenant {
  id: string;
  name: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId: string;
      tenant?: AuthenticatedTenant;
    }
  }
}

export function createRequestContextMiddleware(logger: Logger): RequestHandler[] {
  const assignRequestId: RequestHandler = (req, res, next) => {
    const incoming = req.header('x-request-id');
    const requestId = incoming && incoming.length <= 128 ? incoming : randomUUID();
    req.requestId = requestId;
    res.setHeader('x-request-id', requestId);
    next();
  };

  const httpLogger = pinoHttp({
    logger,
    genReqId: (req, res) => {
      const existingId = res.getHeader('x-request-id');
      if (typeof existingId === 'string' && existingId.length > 0) {
        return existingId;
      }
      const incoming = req.headers['x-request-id'];
      if (typeof incoming === 'string' && incoming.length > 0 && incoming.length <= 128) {
        return incoming;
      }
      return randomUUID();
    },
    customSuccessMessage: (req, res) => `${req.method} ${req.url} -> ${res.statusCode}`,
    customErrorMessage: (req, res, err) =>
      `${req.method} ${req.url} -> ${res.statusCode} (${err.message})`,
  });

  return [assignRequestId, httpLogger];
}
