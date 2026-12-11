## Why

The agent sees only the edges out of the state it is in, so it cannot plan a route through the
workflow: it does not know that a grader waits two states ahead, that a human review sits on the
refund path, or where a failure goes. The per-state view was chosen to keep the cached prefix from
growing with the graph, and to give a prompt injection no map to steer with. The first reason no
longer holds: a map in the static prefix is byte-stable for the whole session and served from the
provider's prefix cache. The second is obscurity: the kernel enforces every edge and every
`requires` whatever the agent knows. Some authors may still want it, so the whole graph is opt-in.

## What Changes

- New `settings.wholeGraph` (boolean, default `false`) in `workflow.yaml`. Omitted or `false`,
  every prompt is byte-identical to today's.
- With `wholeGraph: true`, the cacheable workflow section carries a **workflow map** after the
  title and instructions: every state in declaration order, with its slug, its type marker
  (`human decision node`, `grader`, `code`), `entry` and `terminal` markers, its `summary`, its
  outgoing edges and its `on_error` route.
- Edges out of agent and human states render as the "Current state" block renders them (target
  slug, markers, description). Edges out of grader and code states render **target and markers
  only**: their descriptions are the grading standard.
- The map never renders a state's `instructions`, `title`, `model`, `script`, `budget`,
  `requires`, `locks`, `approvers`, `metadata` or trigger ids. A grader's criteria still reach no
  prompt of the agent it grades.
- A state's `summary` becomes model-visible, but only in a workflow that turns the map on. It is
  the one-line planning blurb.
- The "Current state" block is unchanged: the active state's edges stay where the agent acts.
- The platform prompt's "there is no map of the workflow" paragraph is reworded so it holds
  either way: the agent moves only along the edges under "Current state", whatever else names a
  state.

Not breaking: the default is today's behaviour. Released as a minor version.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflow-spec`: `settings` accepts `wholeGraph`; a state's `summary` reaches the prompt when
  the map is on.
- `runtime`: the graph section renders the workflow map when `settings.wholeGraph` is `true`.
- `governance`: the graph is disclosed from the active state only, unless the workflow opts into
  the map, and even then a grader's criteria and the other undisclosed keys stay out.
- `assembly`: the cacheable prefix stays a function of the header alone without the map, and
  carries the map with it.

## Impact

- Code: `src/machine/spec-schema.ts` (`machineSettingsSchema`), `MachineSettings` in
  `src/machine/types.ts`, `src/workflow/render-prompt.ts` (`renderWorkflowPrompt`),
  `src/core/platform-prompt.md` and its generated module.
- Tests: `src/workflow/render-prompt.test.ts`, `src/machine/spec-schema.test.ts`, and a
  behaviour test asserting the map in the static prefix and its absence by default.
- Docs (`docs/`): the workflow-machine guide ("What the agent sees of the graph"), the
  machine-spec reference (`settings`, `summary`, the transitions heading), the token-efficiency
  guide (layer 5, "The graph is disclosed per state"), and the changelog.
- Authoring skill (`skills/archmax-harness/`): `settings.wholeGraph` and the meaning of `summary`
  once it is on.
- README: no change. The setting is a workflow authoring option, not SDK wiring.
- Cost: with the map on, the prefix grows with the state count. A cache miss pays for it in full;
  a cache hit pays the provider's cached rate.
