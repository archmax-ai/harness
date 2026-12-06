# Tasks

## 1. Deliveries into a running turn

- [x] 1.1 `deliveryUpdate` in `src/workflow/parks.ts`, shared by the park's `applyDelivery` and the take; the note's value cap (D-b).
- [x] 1.2 `normalizeDelivery` in `src/sessions/resume.ts`, called by `deliver`'s validation and the take (D-b).
- [x] 1.3 `src/workflow/deliveries.ts`: `takeDeliveries` and the `deliveredThrough` mark (D-c); the two call sites in `src/workflow/middleware.ts` (D-a).
- [x] 1.4 `createAgent`'s `deliveries`, passed to the root composition only; `PendingDelivery` and `DeliverySource` exported; `deliveredThrough` on `Outcome` and `SessionSummary`; `during` and `sequence` on `delivered`.
- [x] 1.5 Verify `src/behaviour/deliveries.test.ts`: before the next model call, several in order, once across processes, continuing a turn about to complete, the long value, a failing host, a refused entry, automated states, a reply-only turn, a child session, the park budget, no source.

## 2. The wait duration

- [x] 2.1 `src/machine/wait-duration.ts`, read by `resolveWaitUntil` and exported on `/spec`. Verify `wait-duration.test.ts`.

## 3. The context bound

- [x] 3.1 `settings.context` in `src/machine/spec-schema.ts` with `refineSpec`'s cross-check; `WorkflowMachine.contextBound`. Verify `spec-schema.test.ts`.
- [x] 3.2 `src/workflow/context-bound.ts`: `boundSummarization`, added by `src/assembly/compose.ts` where a bound is declared (D-d).
- [x] 3.3 `dropSummarized` at the turn boundary and at a park's resume; `droppedMessages` on `SessionSummary` (D-d).
- [x] 3.4 Verify `src/behaviour/context-bound.test.ts` and the pin in `upstream-additions.test.ts`.

## 4. Whole message checkpoints

- [x] 4.1 `wholeMessagesField` in `src/core/deepagents.ts`; `messageCheckpoints` on `createAgent`, governed and plain (D-e). Verify `src/behaviour/message-checkpoints.test.ts`.

## 5. Documentation

- [x] 5.1 `docs/`: `guides/sessions.md`, `guides/token-efficiency.md`, `reference/public-api.md`, `reference/machine-spec.md`, `reference/glossary.md`, `reference/changelog.md`.
- [x] 5.2 README.md: the two guides under "Next".
- [x] 5.3 `skills/archmax-harness/`: `references/backend-integration.md`, `references/workflow-schema.md`.

## 6. Wrap up

- [x] 6.1 `npm run typecheck`, `npm run lint`, `npm test`, `npx openspec validate --specs`.
- [x] 6.2 Sync the delta specs into `openspec/specs/` and archive the change.
