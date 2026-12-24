## Why

`authoring` is a state key: the inspecting state says `read`, the improving state `read_write`. In
use that turned out to be the wrong grain. Working on the agent's own files is what a workflow is
for, so an author wants to say it once, where the workflow's other settings are, and a host wants to
show it there as one setting. Spread over the states it has to be read off every state to know what
a workflow may change, and an editor needs a section on each of them.

`mounts` already has both grains: a workflow-wide list, and a state that denies. The key fits that.

## What Changes

- **BREAKING** `authoring: read | read_write` moves from a state to the spec root and holds in every
  state. On a state it is an unrecognized key.
- A state that should not have the files denies the mount with `mounts.forbid`, as for any mount.
  `mounts.forbid_always` still denies it workflow-wide, and no `mounts` grant opens it.
- A call on runtime authority (a `file` value) is decided on the workflow's key, the way it is for a
  granted mount, instead of on one state's key.
- `WorkflowMachine.authoringAccess()` takes no state; `workflowGrantedMounts` and
  `workflowMountWritable` answer for authoring mounts.
- `validate` reports the key at the root: nothing to open, all of it denied, or read-only.

Released as a minor version with a breaking note, as keys have been removed before (2.6.0, 2.7.0).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflow-spec`: the root key, its values, and what `validate` reports about it.
- `governance`: how an authoring mount is reached and written, runtime authority included.
- `workspace-and-sessions`: who an authoring mount serves.
- `assembly`: the mount is closed to a workflow without the key.
- `runtime`: evidence under an authoring mount.

## Impact

- **Code:** `src/machine/spec-schema.ts`, `machine.ts`, `types.ts`; `src/kernel/kernel.ts`;
  `src/core/zones.ts`, `mounts.ts`, `workspace-context.ts`; `src/validate/validate.ts`;
  `src/public/spec.ts`.
- **Docs:** `reference/machine-spec.md` (the root key table and section), `reference/public-api.md`,
  `guides/authoring-plane.md`, `guides/workflow-machine.md`, `reference/glossary.md`,
  `reference/changelog.md` (2.11.0), `README.md`, `AGENTS.md`.
- **Authoring skill:** `references/workflow-schema.md`, `backend-integration.md`, `diagnostics.md`.
