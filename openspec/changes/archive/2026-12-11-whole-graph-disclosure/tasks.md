## 1. Schema

- [x] 1.1 Add `wholeGraph: z.boolean().optional()` to `machineSettingsSchema` in `src/machine/spec-schema.ts` and the field to `MachineSettings` in `src/machine/types.ts`. Verify with a `spec-schema.test.ts` case: `wholeGraph: true` loads, `wholeGraph: "yes"` fails naming `settings.wholeGraph`.

## 2. Rendering

- [x] 2.1 Let `renderTransition` in `src/workflow/render-prompt.ts` leave out the description (for grader and code sources). Verify the existing `render-prompt.test.ts` cases still pass unchanged.
- [x] 2.2 Render the workflow map in `renderWorkflowPrompt` when `machine.spec.settings?.wholeGraph` is true: the preamble, every state in declaration order with its type, `entry` and `terminal` markers, `summary`, transition lines (descriptions only out of agent and human states) and an `on error to` line. Update the module docstring's rationale. Verify with `render-prompt.test.ts` cases for each scenario in `specs/runtime/spec.md` ("The workflow map is rendered on request"): every state listed, grader edges without descriptions, `on_error` shown, no `title`/`instructions`/`metadata`/trigger id, and byte-identical output to today's without the setting.

## 3. Platform prompt

- [x] 3.1 Reword `src/core/platform-prompt.md` lines 85-88 so the paragraph holds with and without the map (movement only along the edges under "Current state"; a state named in a map, a message, a file or earlier turns is not reachable from here), then run `npm run generate:prompt`. Verify the generated-module test passes.

## 4. Behaviour

- [x] 4.1 Add a behaviour test under `src/behaviour/` with the scripted fake model: with `settings.wholeGraph: true` the static system block names every state and is byte-identical across calls in two states, and an `archmax_advance` to a state named only in the map is refused off-edge; without the setting the static block names no state. Verify with `npx vitest run` on that file.

## 5. Docs and skill

- [x] 5.1 Update `docs/src/content/docs/guides/workflow-machine.md` ("What the agent sees of the graph"): the opt-in map, what it shows and withholds, and why grader edges show no descriptions. Verify with `npm run docs:build`.
- [x] 5.2 Update `docs/src/content/docs/reference/machine-spec.md`: `settings.wholeGraph`, `summary` ("a label for people and hosts; in the workflow map when `settings.wholeGraph` is on"), the transitions heading and "Nothing else of the target reaches the agent" paragraph. Verify with `npm run docs:build`.
- [x] 5.3 Update `docs/src/content/docs/guides/token-efficiency.md` (layer 5 and "The graph is disclosed per state"): the default prefix stays header-only, and the map is a cached, opt-in cost. Verify with `npm run docs:build`.
- [x] 5.4 Add a changelog entry in `docs/src/content/docs/reference/changelog.md` for the minor release. Verify that it names `settings.wholeGraph` and says the default is unchanged.
- [x] 5.5 Update `skills/archmax-harness/references/workflow-schema.md` (settings table, `summary`) and `SKILL.md` where it describes what the agent sees: when to turn the map on, writing `summary` for the agent, and that a grader's `summary` is visible while criteria belong in `instructions`. Verify that the skill text matches the docs.

## 6. Verification

- [x] 6.1 Run `npm run typecheck`, `npm test` and `npx openspec validate --specs` after syncing. All must pass.
