import type { DeliveryStatus, EndpointStatus, PrismaClient } from '@signalpipe/db';

export interface ClaimedDeliveryContext {
  deliveryId: string;
  eventId: string;
  eventType: string;
  payload: unknown;
  attemptNumber: number;
  maxAttempts: number;
  endpoint: {
    id: string;
    url: string;
    status: EndpointStatus;
    secretEncrypted: string;
    previousSecretEncrypted: string | null;
    previousSecretExpiresAt: Date | null;
  };
}

export interface AttemptOutcomeInput {
  deliveryId: string;
  attemptNumber: number;
  attemptedAt: Date;
  statusCode: number | null;
  responseMs: number;
  error: string | null;
  responseSnippet: string | null;
  nextStatus: DeliveryStatus;
  nextAttemptAt?: Date;
}

export interface DeliveryRepository {
  /**
   * Atomically claims a delivery row (`pending` or `failed` -> `delivering`) and increments
   * `attemptCount`. Returns null if another worker already claimed or finished it.
   */
  claimForDelivery(deliveryId: string, now: Date): Promise<ClaimedDeliveryContext | null>;
  recordAttemptOutcome(outcome: AttemptOutcomeInput): Promise<void>;
  releaseSkipped(deliveryId: string, reason: string): Promise<void>;
}

export class PrismaDeliveryRepository implements DeliveryRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async claimForDelivery(deliveryId: string, now: Date): Promise<ClaimedDeliveryContext | null> {
    const clockSkewCutoff = new Date(now.getTime() + 5_000);
    return this.prisma.$transaction(async (tx) => {
      const claim = await tx.delivery.updateMany({
        where: {
          id: deliveryId,
          OR: [
            { status: 'pending' },
            { status: 'failed', nextAttemptAt: { lte: clockSkewCutoff } },
          ],
        },
        data: {
          status: 'delivering',
          lockedAt: now,
          attemptCount: { increment: 1 },
        },
      });

      if (claim.count === 0) {
        return null;
      }

      const row = await tx.delivery.findUnique({
        where: { id: deliveryId },
        include: {
          event: { select: { id: true, type: true, payload: true } },
          endpoint: {
            select: {
              id: true,
              url: true,
              status: true,
              secretEncrypted: true,
              previousSecretEncrypted: true,
              previousSecretExpiresAt: true,
            },
          },
        },
      });

      if (!row) {
        return null;
      }

      return {
        deliveryId: row.id,
        eventId: row.event.id,
        eventType: row.event.type,
        payload: row.event.payload,
        attemptNumber: row.attemptCount,
        maxAttempts: row.maxAttempts,
        endpoint: row.endpoint,
      };
    });
  }

  async recordAttemptOutcome(outcome: AttemptOutcomeInput): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.deliveryAttempt.create({
        data: {
          deliveryId: outcome.deliveryId,
          attemptNumber: outcome.attemptNumber,
          attemptedAt: outcome.attemptedAt,
          statusCode: outcome.statusCode,
          responseMs: outcome.responseMs,
          error: outcome.error,
          responseSnippet: outcome.responseSnippet,
        },
      }),
      this.prisma.delivery.update({
        where: { id: outcome.deliveryId },
        data: {
          status: outcome.nextStatus,
          lockedAt: null,
          lastStatusCode: outcome.statusCode,
          lastError: outcome.error,
          ...(outcome.nextAttemptAt ? { nextAttemptAt: outcome.nextAttemptAt } : {}),
        },
      }),
    ]);
  }

  async releaseSkipped(deliveryId: string, reason: string): Promise<void> {
    await this.prisma.delivery.update({
      where: { id: deliveryId },
      data: {
        status: 'failed',
        lockedAt: null,
        attemptCount: { decrement: 1 },
        lastError: reason,
      },
    });
  }
}
