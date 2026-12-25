# SignalPipe

Reliable webhook delivery platform with a **transactional outbox**, **HMAC-SHA256 signing**, **exponential backoff with jitter**, **dead-letter queue (DLQ) + replay**, **per-endpoint fairness & circuit breaker**, and a **live SSE dashboard**.

> Built as a production-style monorepo inspired by how Stripe, Razorpay, Shopify, and GitHub deliver webhooks.

## Architecture (Overview)

```text
Customer App --(POST /v1/events + Idempotency-Key)--> API (Express)
                                                         |
                                       1 DB Tx: events + deliveries (Outbox)
                                                         |
                                                PostgreSQL (Source of Truth)
                                                         ^
                             +---------------------------+---------------------------+
                             |                                                       |
                     BullMQ / Redis                                      Sweeper (SKIP LOCKED)
                             |                                           recovers missed/stuck jobs
                      Delivery Worker
           (rate limit, concurrency cap, circuit breaker,
            HMAC-SHA256 signing, SSRF guard, timeout)
                             |
                             +---> Receiver URLs
                             +---> Redis Pub/Sub ---> SSE (/v1/stream) ---> Next.js Dashboard
```

## Monorepo Layout

```text
signalpipe/
├── packages/
│   ├── shared/          # Pure domain logic (errors, API-key hashing, later HMAC & retry)
│   └── db/              # Prisma schema, client singleton, idempotent seed
├── apps/                # Added per milestone: api, worker, dashboard, demo-sender, demo-receiver
├── docs/
│   ├── adr/             # Architecture Decision Records
│   └── benchmarks/      # Real k6, SQL, and chaos test results (never fabricated)
└── docker-compose.yml   # Local PostgreSQL 16 + Redis 7
```

## Local Setup (Milestone 1)

```bash
cp .env.example .env
pnpm install
pnpm infra:up
pnpm db:generate && pnpm db:migrate --name init && pnpm db:seed
```

## Progress Log

- [ ] **Milestone 1:** Repo, setup, CI, and database schema _(files scaffolded — awaiting local verification & first commit)_
- [ ] **Milestone 2:** Ingestion API (auth, endpoints CRUD, transactional outbox, idempotency)
- [ ] **Milestone 3:** Delivery worker (HMAC-SHA256, SSRF guard, timeouts, attempt logging)
- [ ] **Milestone 4:** Retries, dead-letter queue, replay, and crash-recovery sweeper
- [ ] **Milestone 5:** Protection and fairness (rate limit, concurrency cap, circuit breaker)
- [ ] **Milestone 6:** Live Next.js dashboard (SSE, stats, timeline, DLQ replay)
- [ ] **Milestone 7:** Demo sender & configurable flaky receiver
- [ ] **Milestone 8:** Dockerfiles, GitHub Actions CD, AWS EC2 deploy
- [ ] **Milestone 9:** Load tests, chaos tests, benchmarks, README polish
- [ ] **Mock Interview Loop:** Target 85%+ mastery score

## Engineering Standards

See [`.github/pull_request_template.md`](.github/pull_request_template.md) for the Clean Code PR review checklist and [`docs/adr/0001-architecture-decisions.md`](docs/adr/0001-architecture-decisions.md) for architectural trade-offs.
