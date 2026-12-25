# Benchmarks

> **Rule:** Never add an estimated or unmeasured number here or on a resume. Every metric must come from a real script run with raw output saved in this directory.

| Metric                                 | Target / Question                                                                | Status       | Result File |
| -------------------------------------- | -------------------------------------------------------------------------------- | ------------ | ----------- |
| Ingestion throughput & API p95 latency | Max RPS under chosen p95 target (`k6`)                                           | Pending (M9) | —           |
| Event-to-first-attempt p95 latency     | DB timestamp diff (`events.created_at` → first `delivery_attempts.attempted_at`) | Pending (M9) | —           |
| End-to-end delivery throughput         | Deliveries/sec against a fast receiver                                           | Pending (M9) | —           |
| Retry recovery (50% flaky receiver)    | % eventually succeeded vs dead without manual action                             | Pending (M9) | —           |
| Idempotency stress test                | 1,000 duplicate requests → exactly 1 event row                                   | Pending (M9) | —           |
| Crash safety                           | Kill worker mid-run → 0 lost events + recovery time                              | Pending (M9) | —           |
| Fairness isolation                     | Healthy endpoint p95 while 1 endpoint stalls 10s (with vs without protection)    | Pending (M9) | —           |
