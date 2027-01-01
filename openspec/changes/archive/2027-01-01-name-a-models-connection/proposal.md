## Why

A workflow can name the model it runs on, but only as an id over the one endpoint the assembly is
configured with. A host whose environments hold several model connections cannot let one workflow
run on a stronger model of another provider, such as a workflow that reviews and improves the
others. Nor can a workflow ask for more reasoning than the rest of its environment uses.

The skill's skeleton also denies `archmax_reset` in every state. Authors copy the line, although
most workflows lose by it: a session that has to start over is then left without a way back.

## What Changes

- `settings.model` and a state's `model` take a mapping beside the id string:
  `{ id, connection?, reasoningEffort? }`. `connection` names a model connection of the host's
  environment, as a trigger's or a tool entry's `connection` names an access connection. Endpoint,
  credentials and sampling stay out of the spec.
- `modelFactory` receives the declared mapping as a fourth argument. Its third, the id, is
  unchanged, so existing factories keep working.
- `pricing` may be a function of the declared model, so two connections can price one id
  differently.
- A `model-usage` event carries the declared `connection`.
- Without a `modelFactory` there is one endpoint: the reasoning effort applies, and a declared
  connection is reported in a warning.
- The skill's skeleton no longer denies `archmax_reset`, and the skill says that a refinement must
  generalise: change the rule a failure shows, never write the failing case into the instructions.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflow-spec`: what a model declaration may hold.
- `assembly`: what the factory receives, how the default factory reads a declaration, and pricing
  per declared model.
- `runtime`: the `connection` on `model-usage`.
- `documentation`: what the skill teaches about models and refinements.

## Impact

- **Code:** `src/machine/` (`spec-schema.ts`, `types.ts`, `machine.ts`, `lint-spec.ts`),
  `src/env.ts`, `src/assembly/`, `src/workflow/`, `src/core/` (`events.ts`, `usage.ts`).
- **Public API:** `ModelDeclaration`, `ModelSelection` and `Pricing` are new exports;
  `ModelFactory` gains an optional parameter.
- **Docs:** `reference/machine-spec.md`, `reference/public-api.md`, `reference/configuration.md`,
  `reference/changelog.md` (2.13.0). `README.md` shows the id form, which stays; no change.
- **Authoring skill:** `references/workflow-schema.md`, `references/backend-integration.md`,
  `references/cases.md`, and `SKILL.md`, which says how to fix a workflow.
- **Compatibility:** every spec that loads today loads unchanged, with the same hash.
