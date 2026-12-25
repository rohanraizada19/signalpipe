import { WEBHOOK_HEADERS } from '@signalpipe/shared';
import { assertSafeWebhookUrl, type DnsResolver } from './ssrf-guard.js';

const MAX_RESPONSE_SNIPPET_LENGTH = 512;

export interface SendWebhookRequest {
  url: string;
  webhookId: string;
  timestamp: number;
  signatureHeader: string;
  rawBody: string;
}

export interface SendWebhookResult {
  ok: boolean;
  statusCode: number | null;
  responseMs: number;
  error: string | null;
  responseSnippet: string | null;
}

export interface WebhookHttpSender {
  send(request: SendWebhookRequest): Promise<SendWebhookResult>;
}

export interface FetchWebhookSenderOptions {
  timeoutMs: number;
  allowLocalWebhooks: boolean;
  fetchImpl?: typeof fetch;
  dnsResolver?: DnsResolver;
}

function truncateSnippet(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.slice(0, MAX_RESPONSE_SNIPPET_LENGTH);
}

/**
 * Sends a signed HTTP POST with an AbortController timeout, SSRF validation,
 * and disabled redirects (prevents 302 redirect bypass into internal networks).
 */
export class FetchWebhookSender implements WebhookHttpSender {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: FetchWebhookSenderOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async send(request: SendWebhookRequest): Promise<SendWebhookResult> {
    const startedAt = Date.now();

    try {
      await assertSafeWebhookUrl(
        request.url,
        this.options.allowLocalWebhooks,
        this.options.dnsResolver,
      );
    } catch (err) {
      return {
        ok: false,
        statusCode: null,
        responseMs: Date.now() - startedAt,
        error: err instanceof Error ? err.message : 'Blocked by SSRF guard',
        responseSnippet: null,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs);

    try {
      const response = await this.fetchImpl(request.url, {
        method: 'POST',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'SignalPipe-Webhook/1.0',
          [WEBHOOK_HEADERS.id]: request.webhookId,
          [WEBHOOK_HEADERS.timestamp]: String(request.timestamp),
          [WEBHOOK_HEADERS.signature]: request.signatureHeader,
        },
        body: request.rawBody,
      });

      const bodyText = await response.text().catch(() => '');
      const ok = response.status >= 200 && response.status < 300;

      return {
        ok,
        statusCode: response.status,
        responseMs: Date.now() - startedAt,
        error: ok ? null : `Receiver responded with HTTP ${response.status}`,
        responseSnippet: truncateSnippet(bodyText),
      };
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      return {
        ok: false,
        statusCode: null,
        responseMs: Date.now() - startedAt,
        error: isTimeout
          ? `Request timed out after ${this.options.timeoutMs}ms`
          : err instanceof Error
            ? err.message
            : 'Network error during webhook delivery',
        responseSnippet: null,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
