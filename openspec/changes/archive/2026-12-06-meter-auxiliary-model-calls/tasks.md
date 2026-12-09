# Tasks

## 1. The meter

- [x] 1.1 `src/core/usage-meter.ts`: `UsageMeter` (read, hold per session, `take`, `attach`) and `accountedCall` (D-a, D-b).
- [x] 1.2 The marking middleware, last of the agent's (`src/workflow/middleware.ts`, `src/assembly/compose.ts`); the mark around a grader's own call (`src/workflow/grader-state.ts`) (D-c).
- [x] 1.3 `afterModel` reports and commits what the meter held; an automated state's usage is added on top of it (D-d).
- [x] 1.4 The turn runner attaches the meter on `invoke`, `stream` and `streamEvents`, and reports what is left when a turn ends (D-d).
- [x] 1.5 A child's inherited callbacks leave out the caller's meter (`src/workflow/sub-workflow.ts`).
- [x] 1.6 `auxiliary` on the `model-usage` event (D-e).
- [x] 1.7 Verify `src/behaviour/usage-meter.test.ts`: a summary reported, counted and priced; the failed step; a host middleware's own call; own calls of a state and of a child reported once. The grader's is held by `automated-states.test.ts`.

## 2. Documentation

- [x] 2.1 `docs/`: `guides/token-efficiency.md`, `guides/telemetry.md`, `reference/public-api.md`, `reference/changelog.md`.
- [x] 2.2 `skills/archmax-harness/references/backend-integration.md`.
- [x] 2.3 `openspec/specs/workspace-and-sessions/spec.md`.
