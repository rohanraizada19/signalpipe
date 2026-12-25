import { buildWebhookSignatureHeader, decryptSecret } from '@signalpipe/shared';
import type { Logger } from 'pino';
import type { ClaimedDeliveryContext, DeliveryRepository } from './delivery.repository.js';
import type { WebhookHttpSender } from './http-sender.js';

export type DeliveryProcessResult =
  | { status: 'skipped'; reason: 'already_claimed' | 'endpoint_inactive' }
  | { status: 'succeeded'; statusCode: number | null; responseMs: number }
  | { status: 'failed'; statusCode: number | null; responseMs: number; error: string | null };

export interface DeliveryProcessorOptions {
  encryptionKeyHex: string;
  now?: () => Date;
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
 * atomic claim -> endpoint active check -> decrypt secret(s) -> sign -> HTTP POST -> persist attempt.
 */
export class DeliveryProcessor {
  private readonly now: () => Date;

  constructor(
    private readonly repo: DeliveryRepository,
    private readonly sender: WebhookHttpSender,
    private readonly logger: Logger,
    private readonly options: DeliveryProcessorOptions,
  ) {
    this.now = options.now ?? (() => new Date());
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

    const nextStatus = outcome.ok ? 'succeeded' : 'failed';
    await this.repo.recordAttemptOutcome({
      deliveryId: context.deliveryId,
      attemptNumber: context.attemptNumber,
      attemptedAt: claimedAt,
      statusCode: outcome.statusCode,
      responseMs: outcome.responseMs,
      error: outcome.error,
      responseSnippet: outcome.responseSnippet,
      nextStatus,
    });

    this.logger.info(
      {
        deliveryId: context.deliveryId,
        eventId: context.eventId,
        endpointId: context.endpoint.id,
        attemptNumber: context.attemptNumber,
        status: nextStatus,
        statusCode: outcome.statusCode,
        responseMs: outcome.responseMs,
      },
      outcome.ok ? 'Webhook delivered' : 'Webhook delivery attempt failed',
    );

    if (outcome.ok) {
      return {
        status: 'succeeded',
        statusCode: outcome.statusCode,
        responseMs: outcome.responseMs,
      };
    }
    return {
      status: 'failed',
      statusCode: outcome.statusCode,
      responseMs: outcome.responseMs,
      error: outcome.error,
    };
  }
}
