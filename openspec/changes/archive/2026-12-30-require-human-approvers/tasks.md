## 1. Validation

- [x] 1.1 Report a human state whose `approvers` is absent, empty or blank as an error at `states.<slug>.approvers` in `src/machine/lint-spec.ts`. Verify: `src/machine/lint-spec.test.ts` covers the three shapes and a named approver, and `src/validate/validate-human-node.test.ts` that `validateWorkflow` fails on it.
- [x] 1.2 Name approvers on the human states of the live-suite fixtures (`src/live/fixture/`). Verify: `archmax validate` is clean on both.

## 2. Example

- [x] 2.1 Make `escalation` in `examples/customer-support/workflows/order-lookup/` a human state with approvers and a terminal state per outcome, and draw it in `WORKFLOW.md`. Verify: `archmax validate order-lookup` is clean.

## 3. Docs

- [x] 3.1 Update `reference/machine-spec.md`, `guides/workflow-machine.md` and `reference/glossary.md`, and add 2.12.0 to `reference/changelog.md`. Verify: `npm run docs:build`.

## 4. Authoring skill

- [x] 4.1 `SKILL.md`: a step that decides who acts in each state, the wording that gives a missing human state away, and the leaner procedure. Verify: read against the `documentation` delta.
- [x] 4.2 `references/workflow-schema.md`: a human `escalate` in the skeleton, a human-states section, and the trimmed reference. Verify: a test loads the skeleton from the file and validates it without a diagnostic.
- [x] 4.3 `references/code-states-and-scripts.md`, `cases.md`, `diagnostics.md`, `backend-integration.md`: trimmed; the new diagnostic listed. Verify: every item of the `documentation` spec's list is still taught, and every relative link and anchor resolves.

## 5. Integration

- [x] 5.1 `npm run typecheck`, `npm test`, `npm run lint`, `npm run build`, `npm run docs:build` and `openspec validate --specs` pass.
