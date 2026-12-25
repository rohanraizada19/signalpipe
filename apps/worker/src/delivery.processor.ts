import {
  buildWebhookSignatureHeader,
  decideNextAttempt,
  decryptSecret,
  DEFAULT_RETRY_DELAYS_MS,
  DEFAULT_RETRY_JITTER_RATIO,
} from '@signalpipe/shared';
import type { Logger } from 'pino';
import type { ClaimedDeliveryContext, DeliveryRepository } from './delivery.repository.js';
import type { WebhookHttpSender } from './http-sender.js';
import type { DeliveryScheduler } from './queue.js';

export type DeliveryProcessResult =
  | { status: 'skipped'; reason: 'already_claimed' | 'endpoint_inactive' }
  | { status: 'succeeded'; statusCode: number | null; responseMs: number }
  | {
      status: 'failed';
      statusCode: number | null;
      responseMs: number;
      error: string | null;
      nextRetryDelayMs: number;
    }
  | { status: 'dead'; statusCode: number | null; responseMs: number; error: string | null };

export interface DeliveryProcessorOptions {
  encryptionKeyHex: string;
  retryDelaysMs?: readonly number[];
  retryJitterRatio?: number;
  now?: () => Date;
  randomFn?: () => number;
}

function resolveSigningSecrets(
  endpoint: ClaimedDeliveryContext['endpoint'],
  encryptionKeyHex: string,
  now: Date,
): string[] {
  const current = decryptSecret(endpoint.secretEncrypted, encryptionKeyHex);
  const secrets = [current];

  const hasActivePrevious =
    endpoint.previousSecretEncrypted !== null &&
    endpoint.previousSecretExpiresAt !== null &&
    endpoint.previousSecretExpiresAt.getTime() > now.getTime();

  if (hasActivePrevious && endpoint.previousSecretEncrypted) {
    secrets.push(decryptSecret(endpoint.previousSecretEncrypted, encryptionKeyHex));
  }

  return secrets;
}

/**
 * Orchestrates a single webhook delivery attempt:
 * atomic claim -> endpoint active check -> decrypt secret(s) -> sign -> HTTP POST ->
 * persist attempt + retry/dead-letter decision -> best-effort schedule next retry.
 */
export class DeliveryProcessor {
  private readonly now: () => Date;
  private readonly retryDelaysMs: readonly number[];
  private readonly retryJitterRatio: number;

  constructor(
    private readonly repo: DeliveryRepository,
    private readonly sender: WebhookHttpSender,
    private readonly logger: Logger,
    private readonly options: DeliveryProcessorOptions,
    private readonly scheduler?: DeliveryScheduler,
  ) {
    this.now = options.now ?? (() => new Date());
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    this.retryJitterRatio = options.retryJitterRatio ?? DEFAULT_RETRY_JITTER_RATIO;
  }

  async process(deliveryId: string): Promise<DeliveryProcessResult> {
    const claimedAt = this.now();
    const context = await this.repo.claimForDelivery(deliveryId, claimedAt);
    if (!context) {
      this.logger.debug({ deliveryId }, 'Delivery already claimed or finalized; skipping');
      return { status: 'skipped', reason: 'already_claimed' };
    }

    if (context.endpoint.status !== 'active') {
      const reason = `Endpoint is ${context.endpoint.status}`;
      await this.repo.releaseSkipped(deliveryId, reason);
      this.logger.info({ deliveryId, endpointId: context.endpoint.id, reason }, 'Skipped delivery');
      return { status: 'skipped', reason: 'endpoint_inactive' };
    }

    const timestamp = Math.floor(claimedAt.getTime() / 1000);
    const rawBody = JSON.stringify({
      id: context.eventId,
      type: context.eventType,
      timestamp,
      data: context.payload,
    });

    const secrets = resolveSigningSecrets(
      context.endpoint,
      this.options.encryptionKeyHex,
      claimedAt,
    );
    const signatureHeader = buildWebhookSignatureHeader(timestamp, rawBody, secrets);

    const outcome = await this.sender.send({
      url: context.endpoint.url,
      webhookId: context.eventId,
      timestamp,
      signatureHeader,
      rawBody,
    });

    if (outcome.ok) {
      await this.repo.recordAttemptOutcome({
        deliveryId: context.deliveryId,
        attemptNumber: context.attemptNumber,
        attemptedAt: claimedAt,
        statusCode: outcome.statusCode,
        responseMs: outcome.responseMs,
        error: null,
        responseSnippet: outcome.responseSnippet,
        nextStatus: 'succeeded',
      });

      this.logger.info(
        {
          deliveryId: context.deliveryId,
          eventId: context.eventId,
          endpointId: context.endpoint.id,
          attemptNumber: context.attemptNumber,
          status: 'succeeded',
          statusCode: outcome.statusCode,
          responseMs: outcome.responseMs,
        },
        'Webhook delivered',
      );
      return {
        status: 'succeeded',
        statusCode: outcome.statusCode,
        responseMs: outcome.responseMs,
      };
    }

    const decision = decideNextAttempt({
      attemptNumber: context.attemptNumber,
      maxAttempts: context.maxAttempts,
      delaysMs: this.retryDelaysMs,
      jitterRatio: this.retryJitterRatio,
      now: claimedAt,
      randomFn: this.options.randomFn,
    });

    await this.repo.recordAttemptOutcome({
      deliveryId: context.deliveryId,
      attemptNumber: context.attemptNumber,
      attemptedAt: claimedAt,
      statusCode: outcome.statusCode,
      responseMs: outcome.responseMs,
      error: outcome.error,
      responseSnippet: outcome.responseSnippet,
      nextStatus: decision.status,
      ...(decision.nextAttemptAt ? { nextAttemptAt: decision.nextAttemptAt } : {}),
    });

    if (decision.status === 'failed' && this.scheduler) {
      const nextAttemptJobId = `${context.deliveryId}-attempt-${context.attemptNumber + 1}`;
      try {
        await this.scheduler.schedule(context.deliveryId, decision.delayMs, nextAttemptJobId);
      } catch (err) {
        // Postgres already holds next_attempt_at; sweeper will recover this retry safely.
        this.logger.warn(
          { err, deliveryId: context.deliveryId, nextAttemptAt: decision.nextAttemptAt },
          'Failed to schedule delayed retry in Redis; sweeper will recover it',
        );
      }
    }

    this.logger.info(
      {
        deliveryId: context.deliveryId,
        eventId: context.eventId,
        endpointId: context.endpoint.id,
        attemptNumber: context.attemptNumber,
        maxAttempts: context.maxAttempts,
        status: decision.status,
        statusCode: outcome.statusCode,
        responseMs: outcome.responseMs,
        nextRetryDelayMs: decision.delayMs,
      },
      decision.status === 'dead'
        ? 'Webhook moved to dead-letter queue'
        : 'Webhook delivery failed; retry scheduled',
    );

    if (decision.status === 'dead') {
      return {
        status: 'dead',
        statusCode: outcome.statusCode,
        responseMs: outcome.responseMs,
        error: outcome.error,
      };
    }

    return {
      status: 'failed',
      statusCode: outcome.statusCode,
      responseMs: outcome.responseMs,
      error: outcome.error,
      nextRetryDelayMs: decision.delayMs,
    };
  }
}
