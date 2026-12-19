## 1. Schema and machine

- [x] 1.1 Add `authoringAccessSchema` and the state key `authoring` to `src/machine/spec-schema.ts`, the `AuthoringAccess` type to `types.ts`, and both to the `spec` barrel. Verify: `authoring: read` and `read_write` load, `write` and a root key fail (`src/machine/authoring.test.ts`).
- [x] 1.2 Add `WorkflowMachine.authoringAccess(state)`; make `enabledMounts`, `workflowAlwaysMounts` and `workflowGrantedMounts` take the table's prefixes (a bare list still works) and resolve authoring mounts from the state's key; answer `mountWritable` and `workflowMountWritable` for an authoring mount from the key alone. Verify with `src/machine/authoring.test.ts`.

## 2. Mount table and assembly

- [x] 2.1 Add `MountSpec.authoring`, `ResolvedMount.authoring` and `MountPrefixes.authoring` (also listed in `governed`), plus `isAuthoringMount`. Verify with `src/core/mounts.test.ts`.
- [x] 2.2 Let a writable mount declared `authoring: true` share the authoring backend; keep `/workflows/` unmountable. Verify with `src/core/authoring-plane.test.ts`.

## 3. Enforcement and disclosure

- [x] 3.1 Pass the prefixes to the machine from the kernel, the listing redaction and the governance middleware; word the kernel's refusals for an authoring mount. Verify with `src/kernel/kernel.authoring.test.ts`.
- [x] 3.2 Say in the "Current state" block what an authoring mount holds. Verify with `src/core/workspace-prompt.test.ts`.

## 4. Validation

- [x] 4.1 Report a `mounts` grant naming an authoring mount (error), a key that opens nothing, `read_write` over a read-only mount, and a `forbid` on one in a state without the key (warnings); leave authoring mounts out of the missing-root-block warning. Verify with the "authoring" block of `src/validate/validate.test.ts`.

## 5. Behaviour

- [x] 5.1 Add `src/behaviour/authoring.test.ts`: a host serves a draft at `agent/`; a state with `read` reads and is refused a write, a state with `read_write` edits the draft, a state without the key is refused and sees no such directory.

## 6. Docs, README and skill

- [x] 6.1 Update `docs/src/content/docs/reference/machine-spec.md` (state key table, the `authoring` section) and `reference/public-api.md` (mount flag, machine readers, export lists).
- [x] 6.2 Update `docs/src/content/docs/guides/authoring-plane.md` ("Letting a state work on the workspace"), `reference/glossary.md` (authoring mount) and `reference/changelog.md` (2.10.0).
- [x] 6.3 Update `README.md` (a link under "Next").
- [x] 6.4 Update `skills/archmax-harness/references/workflow-schema.md`, `backend-integration.md` and `diagnostics.md`.

## 7. Verification

- [x] 7.1 Sync the delta specs into `openspec/specs/` and run `npm run typecheck`, `npm test`, `npm run build`, `npm run docs:build` and `openspec validate --specs`.
