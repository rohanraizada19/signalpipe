import type { Endpoint } from '@signalpipe/db';
import { decryptSecret, NotFoundError } from '@signalpipe/shared';
import { describe, expect, it } from 'vitest';
import { EndpointService, type EndpointRepository } from './endpoint.service.js';

const KEY = 'f'.repeat(64);
const NOW = new Date('2026-12-25T12:00:00.000Z');

function createInMemoryRepo(): EndpointRepository & { rows: Endpoint[] } {
  const rows: Endpoint[] = [];
  let seq = 1;

  return {
    rows,
    async create(data) {
      const endpoint: Endpoint = {
        id: `00000000-0000-0000-0000-00000000000${seq++}`,
        tenantId: data.tenantId,
        url: data.url,
        description: data.description,
        secretEncrypted: data.secretEncrypted,
        previousSecretEncrypted: null,
        previousSecretExpiresAt: null,
        eventTypes: data.eventTypes,
        status: 'active',
        consecutiveFailures: 0,
        circuitOpenedAt: null,
        pausedReason: null,
        rateLimitPerSec: data.rateLimitPerSec,
        maxConcurrency: data.maxConcurrency,
        createdAt: NOW,
        updatedAt: NOW,
      };
      rows.push(endpoint);
      return endpoint;
    },
    async findAllByTenant(tenantId) {
      return rows.filter((r) => r.tenantId === tenantId);
    },
    async findByIdAndTenant(id, tenantId) {
      return rows.find((r) => r.id === id && r.tenantId === tenantId) ?? null;
    },
    async update(id, data) {
      const target = rows.find((r) => r.id === id);
      if (!target) {
        throw new Error('Missing row');
      }
      Object.assign(target, data, { updatedAt: NOW });
      return target;
    },
    async rotateSecret(id, data) {
      const target = rows.find((r) => r.id === id);
      if (!target) {
        throw new Error('Missing row');
      }
      Object.assign(target, data, { updatedAt: NOW });
      return target;
    },
    async delete(id) {
      const idx = rows.findIndex((r) => r.id === id);
      if (idx >= 0) {
        rows.splice(idx, 1);
      }
    },
  };
}

describe('EndpointService', () => {
  it('encrypts the signing secret at rest and returns plaintext only on creation', async () => {
    const repo = createInMemoryRepo();
    const service = new EndpointService(repo, {
      encryptionKeyHex: KEY,
      rotationGraceHours: 24,
      now: () => NOW,
    });

    const created = await service.createEndpoint('tenant-1', {
      url: 'https://example.com/webhooks',
      eventTypes: ['order.created'],
      rateLimitPerSec: 20,
      maxConcurrency: 5,
    });

    expect(created.secret.startsWith('whsec_')).toBe(true);
    expect(repo.rows[0]?.secretEncrypted).not.toBe(created.secret);
    expect(decryptSecret(repo.rows[0]!.secretEncrypted, KEY)).toBe(created.secret);

    const listed = await service.listEndpoints('tenant-1');
    expect('secret' in listed[0]!).toBe(false);
    expect('secretEncrypted' in listed[0]!).toBe(false);
  });

  it('rotates secrets with a 24-hour grace period keeping the previous encrypted secret', async () => {
    const repo = createInMemoryRepo();
    const service = new EndpointService(repo, {
      encryptionKeyHex: KEY,
      rotationGraceHours: 24,
      now: () => NOW,
    });

    const created = await service.createEndpoint('tenant-1', {
      url: 'https://example.com/webhooks',
      eventTypes: ['*'],
      rateLimitPerSec: 20,
      maxConcurrency: 5,
    });
    const oldEncrypted = repo.rows[0]!.secretEncrypted;

    const rotated = await service.rotateSecret('tenant-1', created.id);
    expect(rotated.secret).not.toBe(created.secret);
    expect(repo.rows[0]!.previousSecretEncrypted).toBe(oldEncrypted);
    expect(rotated.previousSecretExpiresAt?.toISOString()).toBe('2026-12-26T12:00:00.000Z');
  });

  it('resets failure counters when resuming a paused endpoint', async () => {
    const repo = createInMemoryRepo();
    const service = new EndpointService(repo, {
      encryptionKeyHex: KEY,
      rotationGraceHours: 24,
      now: () => NOW,
    });

    const created = await service.createEndpoint('tenant-1', {
      url: 'https://example.com/webhooks',
      eventTypes: ['*'],
      rateLimitPerSec: 20,
      maxConcurrency: 5,
    });
    repo.rows[0]!.status = 'paused';
    repo.rows[0]!.consecutiveFailures = 5;
    repo.rows[0]!.pausedReason = 'circuit_open';

    const resumed = await service.updateEndpoint('tenant-1', created.id, { status: 'active' });
    expect(resumed.status).toBe('active');
    expect(resumed.consecutiveFailures).toBe(0);
    expect(resumed.pausedReason).toBeNull();
  });

  it('returns NotFoundError when another tenant accesses an endpoint', async () => {
    const repo = createInMemoryRepo();
    const service = new EndpointService(repo, {
      encryptionKeyHex: KEY,
      rotationGraceHours: 24,
      now: () => NOW,
    });

    const created = await service.createEndpoint('tenant-1', {
      url: 'https://example.com/webhooks',
      eventTypes: ['*'],
      rateLimitPerSec: 20,
      maxConcurrency: 5,
    });

    await expect(service.getEndpoint('tenant-2', created.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});
