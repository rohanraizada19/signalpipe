import { encryptSecret, verifyWebhookSignature } from '@signalpipe/shared';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { DeliveryProcessor } from './delivery.processor.js';
import type { ClaimedDeliveryContext, DeliveryRepository } from './delivery.repository.js';
import type { SendWebhookRequest, WebhookHttpSender } from './http-sender.js';

const KEY = 'c'.repeat(64);
const NOW = new Date('2026-12-26T12:00:00.000Z');
const NOW_SEC = Math.floor(NOW.getTime() / 1000);
const silentLogger = pino({ level: 'silent' });

function makeContext(overrides: Partial<ClaimedDeliveryContext> = {}): ClaimedDeliveryContext {
  return {
    deliveryId: 'del-1',
    eventId: 'evt-1',
    eventType: 'order.created',
    payload: { orderId: 'ord_1', amount: 500 },
    attemptNumber: 1,
    maxAttempts: 8,
    endpoint: {
      id: 'ep-1',
      url: 'http://localhost:5001/webhook',
      status: 'active',
      secretEncrypted: encryptSecret('whsec_current', KEY),
      previousSecretEncrypted: null,
      previousSecretExpiresAt: null,
    },
    ...overrides,
  };
}

describe('DeliveryProcessor', () => {
  it('signs with current secret, sends POST, and records succeeded attempt', async () => {
    let capturedRequest: SendWebhookRequest | null = null;
    const repo: DeliveryRepository = {
      claimForDelivery: vi.fn(async () => makeContext()),
      recordAttemptOutcome: vi.fn(async () => {}),
      releaseSkipped: vi.fn(async () => {}),
    };
    const sender: WebhookHttpSender = {
      send: vi.fn(async (req) => {
        capturedRequest = req;
        return { ok: true, statusCode: 200, responseMs: 42, error: null, responseSnippet: 'ok' };
      }),
    };

    const processor = new DeliveryProcessor(repo, sender, silentLogger, {
      encryptionKeyHex: KEY,
      now: () => NOW,
    });
    const result = await processor.process('del-1');

    expect(result).toEqual({ status: 'succeeded', statusCode: 200, responseMs: 42 });
    expect(capturedRequest).not.toBeNull();
    expect(
      verifyWebhookSignature({
        timestampHeader: String(capturedRequest!.timestamp),
        signatureHeader: capturedRequest!.signatureHeader,
        rawBody: capturedRequest!.rawBody,
        secret: 'whsec_current',
        nowSeconds: NOW_SEC,
      }),
    ).toEqual({ valid: true });
    expect(repo.recordAttemptOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryId: 'del-1', nextStatus: 'succeeded', statusCode: 200 }),
    );
  });

  it('dual-signs with previous secret while inside rotation grace window', async () => {
    let signatureHeader = '';
    let rawBody = '';
    const context = makeContext({
      endpoint: {
        id: 'ep-1',
        url: 'http://localhost:5001/webhook',
        status: 'active',
        secretEncrypted: encryptSecret('whsec_new', KEY),
        previousSecretEncrypted: encryptSecret('whsec_old', KEY),
        previousSecretExpiresAt: new Date(NOW.getTime() + 60_000),
      },
    });
    const repo: DeliveryRepository = {
      claimForDelivery: vi.fn(async () => context),
      recordAttemptOutcome: vi.fn(async () => {}),
      releaseSkipped: vi.fn(async () => {}),
    };
    const sender: WebhookHttpSender = {
      send: vi.fn(async (req) => {
        signatureHeader = req.signatureHeader;
        rawBody = req.rawBody;
        return { ok: true, statusCode: 200, responseMs: 10, error: null, responseSnippet: null };
      }),
    };

    const processor = new DeliveryProcessor(repo, sender, silentLogger, {
      encryptionKeyHex: KEY,
      now: () => NOW,
    });
    await processor.process('del-1');

    expect(signatureHeader.split(',')).toHaveLength(2);
    expect(
      verifyWebhookSignature({
        timestampHeader: String(NOW_SEC),
        signatureHeader,
        rawBody,
        secret: 'whsec_old',
        nowSeconds: NOW_SEC,
      }),
    ).toEqual({ valid: true });
  });

  it('schedules a delayed retry on failure before maxAttempts and marks dead at maxAttempts', async () => {
    const failingSender: WebhookHttpSender = {
      send: vi.fn(async () => ({
        ok: false,
        statusCode: 500,
        responseMs: 120,
        error: 'Receiver responded with HTTP 500',
        responseSnippet: 'boom',
      })),
    };
    const scheduler = { schedule: vi.fn(async () => {}), close: vi.fn(async () => {}) };

    const retryRepo: DeliveryRepository = {
      claimForDelivery: vi.fn(async () => makeContext({ attemptNumber: 1, maxAttempts: 3 })),
      recordAttemptOutcome: vi.fn(async () => {}),
      releaseSkipped: vi.fn(async () => {}),
    };
    const retryProcessor = new DeliveryProcessor(
      retryRepo,
      failingSender,
      silentLogger,
      {
        encryptionKeyHex: KEY,
        retryDelaysMs: [10_000, 30_000],
        retryJitterRatio: 0,
        now: () => NOW,
      },
      scheduler,
    );
    const retryResult = await retryProcessor.process('del-1');
    expect(retryResult).toMatchObject({ status: 'failed', nextRetryDelayMs: 10_000 });
    expect(scheduler.schedule).toHaveBeenCalledWith('del-1', 10_000, 'del-1-attempt-2');
    expect(retryRepo.recordAttemptOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        nextStatus: 'failed',
        statusCode: 500,
        nextAttemptAt: new Date(NOW.getTime() + 10_000),
      }),
    );

    const deadRepo: DeliveryRepository = {
      claimForDelivery: vi.fn(async () => makeContext({ attemptNumber: 3, maxAttempts: 3 })),
      recordAttemptOutcome: vi.fn(async () => {}),
      releaseSkipped: vi.fn(async () => {}),
    };
    const deadScheduler = { schedule: vi.fn(async () => {}), close: vi.fn(async () => {}) };
    const deadProcessor = new DeliveryProcessor(
      deadRepo,
      failingSender,
      silentLogger,
      {
        encryptionKeyHex: KEY,
        retryDelaysMs: [10_000, 30_000],
        retryJitterRatio: 0,
        now: () => NOW,
      },
      deadScheduler,
    );
    const deadResult = await deadProcessor.process('del-1');
    expect(deadResult.status).toBe('dead');
    expect(deadRepo.recordAttemptOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ nextStatus: 'dead', statusCode: 500 }),
    );
    expect(deadScheduler.schedule).not.toHaveBeenCalled();
  });

  it('skips cleanly if already claimed or endpoint is paused', async () => {
    const sender: WebhookHttpSender = { send: vi.fn() };
    const claimedRepo: DeliveryRepository = {
      claimForDelivery: vi.fn(async () => null),
      recordAttemptOutcome: vi.fn(),
      releaseSkipped: vi.fn(),
    };
    const p1 = new DeliveryProcessor(claimedRepo, sender, silentLogger, {
      encryptionKeyHex: KEY,
      now: () => NOW,
    });
    expect(await p1.process('del-1')).toEqual({ status: 'skipped', reason: 'already_claimed' });

    const pausedRepo: DeliveryRepository = {
      claimForDelivery: vi.fn(async () =>
        makeContext({ endpoint: { ...makeContext().endpoint, status: 'paused' } }),
      ),
      recordAttemptOutcome: vi.fn(),
      releaseSkipped: vi.fn(async () => {}),
    };
    const p2 = new DeliveryProcessor(pausedRepo, sender, silentLogger, {
      encryptionKeyHex: KEY,
      now: () => NOW,
    });
    expect(await p2.process('del-1')).toEqual({ status: 'skipped', reason: 'endpoint_inactive' });
    expect(pausedRepo.releaseSkipped).toHaveBeenCalledWith('del-1', 'Endpoint is paused');
    expect(sender.send).not.toHaveBeenCalled();
  });
});
