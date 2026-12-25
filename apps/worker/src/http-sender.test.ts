import { WEBHOOK_HEADERS } from '@signalpipe/shared';
import { describe, expect, it, vi } from 'vitest';
import { FetchWebhookSender } from './http-sender.js';

describe('FetchWebhookSender', () => {
  it('sends signed POST with manual redirects disabled and marks 2xx as ok', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('ok', { status: 200 }));
    const sender = new FetchWebhookSender({
      timeoutMs: 2000,
      allowLocalWebhooks: true,
      fetchImpl: fetchMock,
    });

    const result = await sender.send({
      url: 'http://localhost:5001/webhook',
      webhookId: 'evt-1',
      timestamp: 1766660000,
      signatureHeader: 'v1=abcd',
      rawBody: '{"id":"evt-1"}',
    });

    expect(result.ok).toBe(true);
    expect(result.statusCode).toBe(200);
    expect(result.error).toBeNull();
    expect(result.responseSnippet).toBe('ok');

    const firstCall = fetchMock.mock.calls[0];
    expect(firstCall).toBeDefined();
    const init = firstCall![1]!;
    expect(init.redirect).toBe('manual');
    const headers = init.headers as Record<string, string>;
    expect(headers[WEBHOOK_HEADERS.id]).toBe('evt-1');
    expect(headers[WEBHOOK_HEADERS.timestamp]).toBe('1766660000');
    expect(headers[WEBHOOK_HEADERS.signature]).toBe('v1=abcd');
  });

  it('treats non-2xx responses (including 3xx redirects) as failures and truncates snippets', async () => {
    const longBody = 'x'.repeat(1000);
    const sender = new FetchWebhookSender({
      timeoutMs: 2000,
      allowLocalWebhooks: true,
      fetchImpl: vi.fn(async () => new Response(longBody, { status: 503 })),
    });

    const result = await sender.send({
      url: 'http://localhost:5001/webhook',
      webhookId: 'evt-1',
      timestamp: 1766660000,
      signatureHeader: 'v1=abcd',
      rawBody: '{}',
    });

    expect(result.ok).toBe(false);
    expect(result.statusCode).toBe(503);
    expect(result.error).toBe('Receiver responded with HTTP 503');
    expect(result.responseSnippet).toHaveLength(512);
  });

  it('returns a timeout failure when AbortError is raised', async () => {
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    const sender = new FetchWebhookSender({
      timeoutMs: 500,
      allowLocalWebhooks: true,
      fetchImpl: vi.fn(async () => {
        throw abortError;
      }),
    });

    const result = await sender.send({
      url: 'http://localhost:5001/slow',
      webhookId: 'evt-1',
      timestamp: 1766660000,
      signatureHeader: 'v1=abcd',
      rawBody: '{}',
    });

    expect(result.ok).toBe(false);
    expect(result.statusCode).toBeNull();
    expect(result.error).toContain('timed out after 500ms');
  });

  it('blocks SSRF targets before calling fetch', async () => {
    const fetchMock = vi.fn();
    const sender = new FetchWebhookSender({
      timeoutMs: 2000,
      allowLocalWebhooks: false,
      fetchImpl: fetchMock,
    });

    const result = await sender.send({
      url: 'http://127.0.0.1:5001/internal',
      webhookId: 'evt-1',
      timestamp: 1766660000,
      signatureHeader: 'v1=abcd',
      rawBody: '{}',
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/restricted/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
