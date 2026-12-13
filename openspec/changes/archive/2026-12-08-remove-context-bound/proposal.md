## Why

`settings.context: { limit, keep }` was added in 2.5.0 for one kind of session: a host's single
session that never ends, which needed its stored conversation to stop growing. Its one host is
replacing that session with ordinary sessions that share a store of their own, so no workflow
declares a bound. Kept, it would be a second summarisation setting beside Deep Agents' own, a
`droppedMessages` counter every host that indexes the conversation has to correct by, and a write
into Deep Agents' private `_summarizationEvent` record that `upstream-additions.test.ts` has to pin.

## What Changes

- **BREAKING** `settings.context` is removed from the workflow schema: a workflow that declares it
  fails to load, naming the key. `machineContextSettingsSchema`, `MachineContextSettings` and
  `CONTEXT_LIMIT_MIN` leave `@archmax-ai/harness/spec`.
- Summarisation is Deep Agents' own at its defaults, and the stored conversation stays whole:
  `SessionSummary.droppedMessages` and the state channel behind it are removed, as is the drop at
  the turn boundary and at a park's resume.
- Kept from 2.5.0: deliveries into a running turn, `messageCheckpoints: "whole"`, the meter for
  every model call of a turn (Deep Agents' summary is still reported, now at its default trigger)
  and `parseWaitDuration`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime`: the requirement for a declared context bound is removed.
- `workflow-spec`: `settings` accepts no `context`.
- `workspace-and-sessions`: the metering scenario for a summary no longer depends on a bound.

## Impact

- Code: `src/workflow/context-bound.ts` and `src/behaviour/context-bound.test.ts` deleted;
  `src/machine/spec-schema.ts`, `machine.ts`, `types.ts`, `src/public/spec.ts`,
  `src/assembly/compose.ts`, `src/workflow/middleware.ts`, `parks.ts`, `state.ts`,
  `src/sessions/summary.ts`; tests in `src/machine/spec-schema.test.ts`,
  `src/behaviour/upstream-additions.test.ts`, `src/behaviour/usage-meter.test.ts` (its scripted
  model declares a small context window, so Deep Agents' default trigger fires).
- Docs: `guides/token-efficiency.md`, `reference/public-api.md`, `reference/machine-spec.md`,
  `reference/glossary.md`, `reference/changelog.md` (2.6.0); `README.md`, `AGENTS.md`; the skill's
  `references/workflow-schema.md` and `references/backend-integration.md`.
- Release: `release:minor`. The key shipped two days earlier and its one host never released it.
