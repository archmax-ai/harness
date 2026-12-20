## Why

A workflow that reviews or improves its own agent has to read the agent's `AGENTS.md`, workflows
and skill bundles, and the improving state has to write them. Today no state can: `workflows/` is
served by the authoring backend alone, and a host that wants a self-improving loop has to mount the
files as an ordinary governed mount and grant it through `mounts.allow`.

That fits badly. A mount grant is resolved for the workflow, so a state shown as reading the
mount writes it as soon as another state asks `access: read_write`. For reference folders that is
a convenience. For the files that define the agent it means the set of states able to change the
agent is wider than the spec says. And the files are the agent's configuration, `AGENTS.md`
included, so they do not belong in a list of data folders.

## What Changes

- New state key `authoring: read | read_write` in `workflow.yaml`. A state without it reaches none
  of the workspace's authoring files. A state's own key is the whole of its access: `read` never
  writes, whatever another state says. There is no root key.
- New mount flag `authoring: true` on a `workspace.mounts` entry. The host serves the workspace
  (its `AGENTS.md`, `workflows/` and `skills/`) under a key of its choosing, from a backend of its
  choosing, so it decides whether a write lands in a draft or in the live files.
- An authoring mount is governed, and only a state's `authoring` key opens it. A `mounts` grant
  naming one is a `validate` error. `mounts.forbid` and `forbid_always` still take it away.
- The kernel, the listing redaction and the "Current state" block treat it as a governed mount
  whose enabling key differs. Refusals name the `authoring` key.
- `AuthoringBackendExposedError` no longer fires for a writable mount declared `authoring: true`.
  `/workflows/` itself stays unmountable.
- `MountPrefixes` gains `authoring`. `WorkflowMachine` gains `authoringAccess(state)`, and its
  `enabledMounts`, `workflowAlwaysMounts` and `workflowGrantedMounts` accept the table's prefixes
  as well as a bare list of governed names.

Not breaking: a spec without the key and a table without the flag behave as today. Released as a
minor version.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflow-spec`: the state key, its values, and what `validate` reports about it.
- `governance`: how an authoring mount is reached and written, and the refusals.
- `workspace-and-sessions`: the mount flag and what it resolves to.
- `assembly`: a writable authoring mount may share the authoring backend.
- `runtime`: an advance's evidence is held to the mounts the attaching state reaches.

## Impact

- **Code:** `src/machine/spec-schema.ts`, `types.ts`, `machine.ts`; `src/core/mounts.ts`,
  `zones.ts`, `workspace-context.ts`, `mount-prompt.ts`, `state-listing.ts`;
  `src/kernel/kernel.ts`; `src/workflow/governance.ts`, `control-tools.ts`,
  `automated-controls.ts`; `src/validate/validate.ts`; the root and `spec` barrels.
- **Docs:** `reference/machine-spec.md` (the state key), `reference/public-api.md` (the mount
  flag, the machine readers, the export lists), `guides/authoring-plane.md` (letting a state work
  on the workspace), `guides/workflow-machine.md` (evidence), `reference/glossary.md` (authoring
  mount), `reference/changelog.md`.
- **README.md:** one link under "Next".
- **Authoring skill:** `skills/archmax-harness/references/workflow-schema.md` (state key, a
  section on working on the agent's own workspace), `backend-integration.md` (the mount flag),
  `diagnostics.md` (the new findings and refusals).
