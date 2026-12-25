import type { RequestHandler } from 'express';
import type { PrismaClient } from '@signalpipe/db';
import { hashApiKey, UnauthorizedError } from '@signalpipe/shared';
import { asyncHandler } from './async-handler.js';

function extractApiKey(authHeader?: string, apiKeyHeader?: string): string | null {
  if (apiKeyHeader && apiKeyHeader.trim().length > 0) {
    return apiKeyHeader.trim();
  }
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    return token.length > 0 ? token : null;
  }
  return null;
}

/**
 * Authenticates requests by hashing the provided API key (SHA-256) and looking up
 * the owning tenant. Accepts either `X-API-Key: <key>` or `Authorization: Bearer <key>`.
 */
export function createAuthMiddleware(prisma: PrismaClient): RequestHandler {
  return asyncHandler(async (req, _res, next) => {
    const rawKey = extractApiKey(req.header('authorization'), req.header('x-api-key'));
    if (!rawKey) {
      throw new UnauthorizedError('Missing API key (provide X-API-Key or Bearer token)');
    }

    const apiKeyHash = hashApiKey(rawKey);
    const tenant = await prisma.tenant.findUnique({
      where: { apiKeyHash },
      select: { id: true, name: true },
    });

    if (!tenant) {
      throw new UnauthorizedError('Invalid API key');
    }

    req.tenant = tenant;
    next();
  });
}
