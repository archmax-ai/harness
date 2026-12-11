## Context

`renderWorkflowPrompt` (`src/workflow/render-prompt.ts`) renders layer 5, the workflow header:
title and root instructions, no state. `renderStateGraph` renders the active state's edges into
the volatile "Current state" block, using `renderTransitions`/`renderTransition`, which also
render a grader's task. The platform prompt (`src/core/platform-prompt.md`, compiled into
`platform-prompt.generated.ts`) tells the agent "there is no map of the workflow to consult".
Prompt caching is the provider's or the gateway's since 2.7.0. The harness only keeps the prefix
byte-stable. See proposal.md for why.

## Goals / Non-Goals

**Goals:**
- One opt-in key, `settings.wholeGraph`, rendering a map in the cacheable prefix.
- Reuse the existing transition rendering so a map line and a "Current state" line never differ.
- Default prompts byte-identical to today's.

**Non-Goals:**
- No per-state opt-out and no choice of which fields to show.
- No `requires`, `locks` or variable names in the map. Planning on them can be added later if
  sessions show a need.
- No change to the kernel, `archmax_advance`, or the "Current state" block.
- No map for the plain agent, and no change to what a grader's own model calls see.

## Decisions

**Boolean `settings.wholeGraph`, camelCase.** Settings keys are camelCase (`timeoutMs`,
`maxPtcCalls`). A boolean covers the two behaviours that exist. An enum (`graph: state | workflow`)
would only anticipate a third mode nobody asked for. `settings` belongs to `MachineSettings`, which
is part of the spec hash, so turning the map on mints a new spec version. That is right: the
prompt changes.

**The map lives in layer 5, after the instructions and before `WORKFLOW.md`.** It is a pure
function of the spec, so it is stable across states and turns and caches as part of the prefix.
Putting it in the volatile block would pay for it uncached on every call.

**Render with the existing `renderTransition`.** An agent or human state's edges call it as is. A
grader or code state's edges render its head only (slug and markers, no description), which
`renderTransition` already builds before appending the description. The cleanest seam is an
option on `renderTransition` that leaves the description out. The map's format:

```text
## Workflow map

Every state of this workflow, for planning. You move only along the transitions listed under
"Current state"; naming a state here does not make it reachable from where you are.

- `identify-case` (entry) — Route the request to exactly one path.
  - to `orders-question` — The customer is asking about order status, shipping or tracking.
  - to `refund-request` — The customer wants money back.
- `refund-request` — Evaluate the refund.
  - to `refund-review` (human decision node) — The refund is over $50.
  - on error to `escalate`
- `review-enrichment` (grader)
  - to `enrich-order`
  - to `done` (terminal)
- `done` (terminal)
```

A state with an `on_error` gets one `- on error to \`slug\`` line after its edges. State order is
the spec's declaration order, which YAML parsing preserves.

**`entry` without trigger ids.** Trigger ids belong to callers, and the spec already discloses
only the run's own signature. The marker is enough to tell the agent where `archmax_reset` and new
runs begin.

**Platform prompt: one wording true either way.** Lines 85-88 become: the agent is shown the edges
out of the current state under "Current state", and moves only along those. A state named anywhere
else (a workflow map, a message, a file, its own earlier turns) is not somewhere it can move to
from here. No conditional fragment and no marker comments. A workspace that overrides the
platform prompt with `.platform/system/GRAPH_STATE.md` keeps its own text.

**`summary` keeps its role and gains a reader.** Without the map nothing changes. With it, the
summary is the state's line in the map, so docs and the skill tell authors to write it for the
agent once the map is on.

## Risks / Trade-offs

- [Prefix grows with the graph] → It is opt-in, and the bytes are stable across the session. A
  cold cache pays for them once. The token-efficiency guide says so.
- [A prompt injection gets a map] → Movement is still kernel-checked, and a governance scenario
  pins that a state named in the map cannot be advanced to off-edge. Authors who want obscurity
  leave the setting off.
- [An author writes grading criteria in a grader's `summary`] → `summary` is rendered for every
  state type, a grader's included. Docs and the skill warn that a grader's `summary` is visible
  once the map is on, and that criteria belong in `instructions`.
- [An agent reads the map as a shortcut and tries off-edge advances] → The map's preamble and the
  platform prompt both say movement is edge-only. A refused advance costs one tool round-trip.

## Migration Plan

None: the default is today's behaviour. Released as a minor version with a changelog entry.
