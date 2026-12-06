## Why

A host that keeps one session alive for months, fed by a mailbox, webhooks and a schedule, runs
into three limits of the runtime.

- **An event cannot reach a working agent.** `deliver` needs a parked session, and a session has
  one writer. An event that arrives during a turn waits for the turn to end and costs a turn of its
  own. LangGraph takes input once per run, so nothing can be pushed into a running one; the
  frameworks' own extension point is a middleware hook that pulls before a model call, and the
  harness already owns those hooks.
- **Nothing bounds a session's context.** Deep Agents summarises at 85% of the model's input limit,
  or at 170,000 estimated tokens for a model LangChain has no profile of, and no option of the
  harness reaches those numbers. Its middleware also never shortens what is stored: it records
  where its summary ends and filters per call, so the stored conversation of a session with no last
  turn only grows.
- **A raw checkpoint no longer holds the conversation.** Since Deep Agents 1.17 the `messages`
  channel is checkpointed as deltas, with the whole list only at a snapshot every fifty updates. A
  host that reads a raw checkpoint, or whose store keeps only a session's newest checkpoint, finds
  no messages there.

A host also has no way to read a span in the spelling `archmax_wait` reads its `until` in: the
grammar is private to the control tools.

## What Changes

- **`deliveries` on `createAgent`.** `{ take(sessionId) }` answers with the session's pending
  deliveries, each a `TriggerDelivery` with a host-assigned `sequence`. A running turn calls it
  before each model call of an agent state and once more before it completes, and applies what it
  is handed through the function a delivery into a park is applied by. Each sequence is applied
  once: the session records the highest as `deliveredThrough`, readable on `Outcome` and
  `SessionSummary`. The `delivered` event gains `during` and `sequence`.
- **`settings.context: { limit, keep }`.** The two numbers, in tokens, that Deep Agents' own
  summarisation middleware is given for this workflow. Under a declared bound the messages a
  summary covers leave the stored conversation when the session next takes input, counted as
  `droppedMessages` on `SessionSummary`.
- **`messageCheckpoints: "whole"` on `createAgent`.** The agent declares the `messages` field
  itself, so every checkpoint carries the whole list. `"delta"`, Deep Agents' own channel, stays
  the default.
- **`parseWaitDuration` on `@archmax-ai/harness/spec`.** The relative half of `until`'s grammar,
  as one browser-safe function the wait tool reads through too.
- **An `[event]` note carries a delivered value up to 400 characters** and names a longer one with
  its length. This also applies to a delivery into a park: a delivered value longer than that is no
  longer inlined in the transcript.
- Everything else is additive: a host and a workflow that pass nothing new see no difference.
  Released as a minor version.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime`: two new requirements, "A running turn takes the host's pending deliveries" and "A
  declared context bound configures summarisation and bounds the stored conversation"; `deliver`'s
  note and event; the wait duration's one reader.
- `assembly`: the extension options gain `deliveries` and `messageCheckpoints`.
- `workflow-spec`: `settings` gains `context`.
- `workspace-and-sessions`: a new requirement, "Whole message checkpoints on request".

## Impact

- **Code**: `src/workflow/deliveries.ts` (the take), `src/workflow/parks.ts` (the shared
  `deliveryUpdate`, the note's cap), `src/workflow/middleware.ts` (the two call sites, the drop at
  the turn boundary), `src/workflow/context-bound.ts` (the middleware's settings and the drop),
  `src/sessions/resume.ts` (`PendingDelivery`, `DeliverySource`, the shared validation,
  `deliveredThrough`), `src/sessions/summary.ts`, `src/workflow/state.ts` (two channels),
  `src/core/events.ts`, `src/core/deepagents.ts` (`wholeMessagesField`), `src/assembly/` (the three
  options), `src/machine/spec-schema.ts` and `machine.ts` (`settings.context`),
  `src/machine/wait-duration.ts`, `src/public/spec.ts`, `src/index.ts`.
- **`docs/`**: `guides/sessions.md` (an event that arrives while the session is working),
  `guides/token-efficiency.md` (bounding a long session), `reference/public-api.md` (the two
  options, the summary's counters, the `delivered` event, the new exports),
  `reference/machine-spec.md` (`settings.context`), `reference/glossary.md` (pending delivery,
  context bound), `reference/changelog.md`.
- **README.md**: the two guides are linked from "Next".
- **`skills/archmax-harness/`**: `references/backend-integration.md` (events for a working session,
  the two options, the `delivered` event) and `references/workflow-schema.md` (`settings.context`).
