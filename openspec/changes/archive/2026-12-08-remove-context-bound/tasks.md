# Tasks

## 1. Remove the bound

- [x] 1.1 Delete `src/workflow/context-bound.ts`; drop its use from `src/assembly/compose.ts`, `src/workflow/middleware.ts` and `src/workflow/parks.ts`.
- [x] 1.2 `settings.context` out of `src/machine/spec-schema.ts` (schema, `CONTEXT_LIMIT_MIN`, the `keep` below `limit` check), `machine.ts` (`contextBound`), `types.ts` and `src/public/spec.ts`.
- [x] 1.3 `droppedMessages` out of `src/workflow/state.ts` and `src/sessions/summary.ts`.
- [x] 1.4 Tests: delete `src/behaviour/context-bound.test.ts` and the record test in `upstream-additions.test.ts`; drop the bound's cases from `spec-schema.test.ts`; `usage-meter.test.ts` summarises at Deep Agents' default trigger through `SummarizingModel`'s profile.

## 2. Documentation

- [x] 2.1 `docs/`: `guides/token-efficiency.md` (a long session), `reference/public-api.md`, `reference/machine-spec.md`, `reference/glossary.md`, `reference/changelog.md` (2.6.0).
- [x] 2.2 `README.md`, `AGENTS.md`, `skills/archmax-harness/references/workflow-schema.md` and `backend-integration.md`.
- [x] 2.3 Specs: `runtime`, `workflow-spec`, `workspace-and-sessions`.

## 3. Verify

- [x] 3.1 `npm run typecheck`, `npm test`, `npm run lint`.
