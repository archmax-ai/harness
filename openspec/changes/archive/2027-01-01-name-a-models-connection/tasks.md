## 1. Spec

- [x] 1.1 Accept the mapping at `settings.model` and a state's `model`, and compare declarations rather than strings in the redundancy warning. Verify: `spec-schema.test.ts`, `machine.test.ts`, `lint-spec.test.ts`.

## 2. Assembly

- [x] 2.1 Hand the declaration to `modelFactory`, build one model per distinct declaration for the agent and the grader role, and apply a declared reasoning effort to the env-built model. Verify: `src/behaviour/models.test.ts`, `src/env.test.ts`.
- [x] 2.2 Warn once when a connection is declared and no factory can resolve it. Verify: `src/behaviour/models.test.ts`.
- [x] 2.3 Take `pricing` as a function of the declaration, for states, graders and the calls around them, and put `connection` on `model-usage`. Verify: `src/behaviour/token-accounting.test.ts`.

## 3. Docs and skill

- [x] 3.1 Update `reference/machine-spec.md`, `reference/public-api.md`, `reference/configuration.md` and add 2.13.0 to `reference/changelog.md`. Verify: `npm run docs:build`.
- [x] 3.2 Skill: the mapping in `workflow-schema.md` and `backend-integration.md`, a skeleton that leaves `archmax_reset` available, and refinements that generalise in `SKILL.md` and `cases.md`. Verify: the skeleton test passes.

## 4. Integration

- [x] 4.1 `npm run typecheck`, `npm test`, `npm run lint`, `npm run build`, `npm run docs:build` and `openspec validate --specs` pass.
