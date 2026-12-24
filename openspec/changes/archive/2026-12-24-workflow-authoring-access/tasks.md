## 1. Schema, machine and kernel

- [x] 1.1 Move `authoring` from `machineStateSchema` to `machineSpecSchema`. Verify: both accesses load at the root, a state's key fails (`src/machine/authoring.test.ts`).
- [x] 1.2 `WorkflowMachine.authoringAccess()` reads the root key; `enabledMounts`, `mountWritable`, `workflowGrantedMounts` and `workflowMountWritable` answer from it. Verify with `src/machine/authoring.test.ts`.
- [x] 1.3 Decide runtime authority under an authoring mount on the workflow's key and word both refusals for the workflow. Verify with `src/kernel/kernel.authoring.test.ts`.

## 2. Validation

- [x] 2.1 Report the key once at `authoring`: nothing to open, `forbid_always` naming every mount, `read_write` on a read-only host. Verify with the "authoring" block of `src/validate/validate.test.ts`.

## 3. Behaviour

- [x] 3.1 Rewrite `src/behaviour/authoring.test.ts` for the root key: read and write, read alone, a state that denies the mount, a workflow without the key, a `file` value.

## 4. Docs, README and skill

- [x] 4.1 Update `reference/machine-spec.md`, `reference/public-api.md`, `guides/authoring-plane.md`, `guides/workflow-machine.md`, `reference/glossary.md`, `reference/changelog.md`, `README.md` and `AGENTS.md`.
- [x] 4.2 Update the authoring skill's `workflow-schema.md`, `backend-integration.md` and `diagnostics.md`.

## 5. Verification

- [x] 5.1 Sync the delta specs and run `npm run typecheck`, `npm test`, `npm run lint`, `npm run build`, `npm run docs:build` and `openspec validate --specs`.
