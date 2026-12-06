## Why

A session's usage is read from the message a state's model call returns. A model call made around
that call returns no message of the session, so it was never metered:

- **Deep Agents' summary of the older conversation** is the one every session can make. It runs on
  the workflow's model, inside Deep Agents' own middleware, before the state's call. With a context
  bound (`settings.context`) it happens often, on a prompt of up to `limit` tokens.
- **A host's middleware or tool** that calls a chat model of its own has no way to report it.

A host that caps or bills spend from `model-usage` events undercounts by exactly those calls.

## What Changes

- **A usage meter on every governed turn.** One LangChain callback handler, attached to the turn's
  callbacks by the turn runner. LangChain reports every chat-model call of a run to it, whoever
  makes the call, so no model is wrapped and no caller has to cooperate.
- **A state's own call is passed by.** It stays accounted from its message, as before. The mark
  around it is a middleware that is the last of the agent's, so it covers that call and nothing
  else. A grader's own calls carry the same mark.
- **What the meter read is reported by the model step that follows.** One `model-usage` event a
  call, flagged `auxiliary: true`, under the session's state, ahead of the state's own call, and
  added to the session's `usage` in the same update. What no model step follows is reported when
  the turn ends.
- **A child session meters itself.** The caller's meter is left out of the callbacks a child
  inherits, as the caller's stream handlers already are.

Nothing changes for a session in which no such call is made. A host that sums `model-usage` events
needs no change; one that counts answers skips the events flagged `auxiliary`.

## Capabilities

### Modified Capabilities

- `workspace-and-sessions`: a model call made around a state's own is metered.

## Impact

- **Code**: `src/core/usage-meter.ts` (the meter and the mark), `src/workflow/middleware.ts` (the
  marking middleware; the model step reports and commits), `src/workflow/grader-state.ts` (the
  mark), `src/workflow/turn-runner.ts` (attaching; reporting at a turn's end),
  `src/workflow/sub-workflow.ts` (a child's inherited callbacks), `src/assembly/compose.ts`,
  `src/core/events.ts` (`auxiliary` on `model-usage`).
- **`docs/`**: `guides/token-efficiency.md` (which calls are reported), `guides/telemetry.md`,
  `reference/public-api.md` (the event), `reference/changelog.md`.
- **`skills/archmax-harness/`**: `references/backend-integration.md` (the event).
- **Not changed**: a plain agent emits no usage events, as before. An auxiliary call is no
  telemetry span.
