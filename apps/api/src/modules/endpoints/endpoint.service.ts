import type { Endpoint, EndpointStatus, PrismaClient } from '@signalpipe/db';
import { encryptSecret, generateWebhookSecret, NotFoundError } from '@signalpipe/shared';
import type { CreateEndpointInput, UpdateEndpointInput } from './endpoint.schemas.js';

/** Safe API representation — never exposes encrypted or plaintext secrets after creation/rotation. */
export interface EndpointResponse {
  id: string;
  url: string;
  description: string | null;
  eventTypes: string[];
  status: EndpointStatus;
  consecutiveFailures: number;
  pausedReason: string | null;
  previousSecretExpiresAt: Date | null;
  rateLimitPerSec: number;
  maxConcurrency: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface EndpointWithSecretResponse extends EndpointResponse {
  secret: string;
}

export interface EndpointRepository {
  create(data: {
    tenantId: string;
    url: string;
    description: string | null;
    secretEncrypted: string;
    eventTypes: string[];
    rateLimitPerSec: number;
    maxConcurrency: number;
  }): Promise<Endpoint>;
  findAllByTenant(tenantId: string): Promise<Endpoint[]>;
  findByIdAndTenant(id: string, tenantId: string): Promise<Endpoint | null>;
  update(
    id: string,
    data: {
      url?: string;
      description?: string | null;
      eventTypes?: string[];
      status?: EndpointStatus;
      rateLimitPerSec?: number;
      maxConcurrency?: number;
      pausedReason?: string | null;
      consecutiveFailures?: number;
      circuitOpenedAt?: Date | null;
    },
  ): Promise<Endpoint>;
  rotateSecret(
    id: string,
    data: {
      secretEncrypted: string;
      previousSecretEncrypted: string;
      previousSecretExpiresAt: Date;
    },
  ): Promise<Endpoint>;
  delete(id: string): Promise<void>;
}

export class PrismaEndpointRepository implements EndpointRepository {
  constructor(private readonly prisma: PrismaClient) {}

  create(data: Parameters<EndpointRepository['create']>[0]): Promise<Endpoint> {
    return this.prisma.endpoint.create({ data });
  }

  findAllByTenant(tenantId: string): Promise<Endpoint[]> {
    return this.prisma.endpoint.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  findByIdAndTenant(id: string, tenantId: string): Promise<Endpoint | null> {
    return this.prisma.endpoint.findFirst({
      where: { id, tenantId },
    });
  }

  update(id: string, data: Parameters<EndpointRepository['update']>[1]): Promise<Endpoint> {
    return this.prisma.endpoint.update({ where: { id }, data });
  }

  rotateSecret(
    id: string,
    data: Parameters<EndpointRepository['rotateSecret']>[1],
  ): Promise<Endpoint> {
    return this.prisma.endpoint.update({ where: { id }, data });
  }

  async delete(id: string): Promise<void> {
    await this.prisma.endpoint.delete({ where: { id } });
  }
}

function toEndpointResponse(endpoint: Endpoint): EndpointResponse {
  return {
    id: endpoint.id,
    url: endpoint.url,
    description: endpoint.description,
    eventTypes: endpoint.eventTypes,
    status: endpoint.status,
    consecutiveFailures: endpoint.consecutiveFailures,
    pausedReason: endpoint.pausedReason,
    previousSecretExpiresAt: endpoint.previousSecretExpiresAt,
    rateLimitPerSec: endpoint.rateLimitPerSec,
    maxConcurrency: endpoint.maxConcurrency,
    createdAt: endpoint.createdAt,
    updatedAt: endpoint.updatedAt,
  };
}

export interface EndpointServiceOptions {
  encryptionKeyHex: string;
  rotationGraceHours: number;
  now?: () => Date;
}

export class EndpointService {
  private readonly now: () => Date;

  constructor(
    private readonly repo: EndpointRepository,
    private readonly options: EndpointServiceOptions,
  ) {
    this.now = options.now ?? (() => new Date());
  }

  async createEndpoint(
    tenantId: string,
    input: CreateEndpointInput,
  ): Promise<EndpointWithSecretResponse> {
    const plaintextSecret = generateWebhookSecret();
    const secretEncrypted = encryptSecret(plaintextSecret, this.options.encryptionKeyHex);

    const created = await this.repo.create({
      tenantId,
      url: input.url,
      description: input.description ?? null,
      secretEncrypted,
      eventTypes: input.eventTypes,
      rateLimitPerSec: input.rateLimitPerSec,
      maxConcurrency: input.maxConcurrency,
    });

    return { ...toEndpointResponse(created), secret: plaintextSecret };
  }

  async listEndpoints(tenantId: string): Promise<EndpointResponse[]> {
    const endpoints = await this.repo.findAllByTenant(tenantId);
    return endpoints.map(toEndpointResponse);
  }

  async getEndpoint(tenantId: string, endpointId: string): Promise<EndpointResponse> {
    const endpoint = await this.requireOwnedEndpoint(tenantId, endpointId);
    return toEndpointResponse(endpoint);
  }

  async updateEndpoint(
    tenantId: string,
    endpointId: string,
    input: UpdateEndpointInput,
  ): Promise<EndpointResponse> {
    await this.requireOwnedEndpoint(tenantId, endpointId);

    // Manually resuming an endpoint resets failure/circuit-breaker state cleanly.
    const resumeReset =
      input.status === 'active'
        ? { consecutiveFailures: 0, circuitOpenedAt: null, pausedReason: null }
        : {};

    const updated = await this.repo.update(endpointId, {
      ...input,
      ...resumeReset,
    });
    return toEndpointResponse(updated);
  }

  async rotateSecret(tenantId: string, endpointId: string): Promise<EndpointWithSecretResponse> {
    const existing = await this.requireOwnedEndpoint(tenantId, endpointId);
    const newSecret = generateWebhookSecret();
    const secretEncrypted = encryptSecret(newSecret, this.options.encryptionKeyHex);
    const expiresAt = new Date(
      this.now().getTime() + this.options.rotationGraceHours * 60 * 60 * 1000,
    );

    const updated = await this.repo.rotateSecret(endpointId, {
      secretEncrypted,
      previousSecretEncrypted: existing.secretEncrypted,
      previousSecretExpiresAt: expiresAt,
    });

    return { ...toEndpointResponse(updated), secret: newSecret };
  }

  async deleteEndpoint(tenantId: string, endpointId: string): Promise<void> {
    await this.requireOwnedEndpoint(tenantId, endpointId);
    await this.repo.delete(endpointId);
  }

  private async requireOwnedEndpoint(tenantId: string, endpointId: string): Promise<Endpoint> {
    const endpoint = await this.repo.findByIdAndTenant(endpointId, tenantId);
    if (!endpoint) {
      throw new NotFoundError('Endpoint', endpointId);
    }
    return endpoint;
  }
}
