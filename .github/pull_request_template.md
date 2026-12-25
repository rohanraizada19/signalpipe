## Summary

<!-- What does this PR change and why? Link the milestone issue. -->

## Concepts Learned / Design Decisions

<!-- Briefly explain any architectural trade-off or pattern introduced here. -->

## Clean Code Review Checklist

- [ ] **Single Responsibility:** Each module/function does one clear job; no business logic inside HTTP/queue handlers.
- [ ] **Readability & Naming:** Clear, intention-revealing names; small cohesive functions; no magic numbers.
- [ ] **Types & Boundaries:** Strict TypeScript (zero `any`); all external inputs validated (Zod).
- [ ] **Error Handling:** Typed `AppError` subclasses; no swallowed errors; safe user-facing messages.
- [ ] **Security:** No secrets committed; API keys hashed; signing secrets encrypted at rest; timing-safe comparisons where applicable.
- [ ] **Tests & CI:** Unit/integration tests added for new logic; lint, typecheck, tests, and build pass.
- [ ] **Scope:** Minimal slice — no unrelated refactors or dead code.

## Verification Output

<!-- Paste the commands you ran and the real output (no invented numbers). -->
