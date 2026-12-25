# ADR-0001: Core Architecture Decisions

**Date:** 2026-12-25  
**Status:** Accepted

## Decisions

1. **PostgreSQL + Prisma over MySQL**
   - Native `JSONB` payloads, `String[]` array columns for `event_types`, strong transactional guarantees, and `SELECT ... FOR UPDATE SKIP LOCKED` for the crash-recovery sweeper.
2. **Transactional Outbox + `enqueued_at` Dispatch Tracking**
   - Writing `events` and `deliveries` in one DB transaction guarantees no event is ever lost before commit.
   - Tracking `enqueued_at` and `locked_at` lets a periodic sweeper catch deliveries missed if the API crashes between `COMMIT` and `queue.add()`, or if a worker dies mid-delivery.
3. **API Keys Hashed (SHA-256), Endpoint Secrets Encrypted (AES-256-GCM)**
   - API keys only need verification → one-way SHA-256 hash (safe for high-entropy CSPRNG tokens).
   - Outbound signing secrets must be recovered to compute `HMAC-SHA256` signatures → encrypted at rest with AES-256-GCM. Rotation keeps a `previous_secret_encrypted` grace window so receivers do not drop in-flight webhooks.
4. **Redis + BullMQ over Kafka (for MVP)**
   - Delayed jobs for exponential backoff, simple ops on a single VM, lower latency and operational overhead than Kafka at MVP scale.
   - Trade-off: durability comes from PostgreSQL (source of truth), _not_ Redis. We would migrate to Kafka/SQS/NATS when multi-consumer replay logs or >50–100M events/day justify partitioning and retention infrastructure.
5. **At-Least-Once Delivery**
   - Exactly-once over unreliable HTTP networks is impossible (TCP/app ack loss). Receivers de-duplicate using `Webhook-Id`. Ordering is not guaranteed in MVP.
6. **Express + TypeScript + Layered Architecture**
   - Thin controllers → framework-agnostic services → Prisma/Redis repositories → pure shared domain helpers (`@signalpipe/shared`).
7. **Retry Schedule**
   - 8 total attempts (1 initial + 7 retries: `10s, 30s, 2m, 10m, 1h, 3h, 6h`) with ±20% jitter, env-configurable so local demos run in seconds.
