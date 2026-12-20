## ADDED Requirements

### Requirement: An authoring mount is reachable only where the acting state's authoring key asks

A mount the host declares an authoring mount (`MountSpec.authoring`) SHALL be reachable from a state
only when that state's own spec carries `authoring: read` or `authoring: read_write`, and no
`mounts.forbid_always` or state `mounts.forbid` names it. It SHALL be writable from a state only
when the host serves it writable and that state's own key says `authoring: read_write`
(`WorkflowMachine.mountWritable`). A `mounts` grant naming it SHALL open nothing, and no other
state's key SHALL widen a state's access. `WorkflowMachine.enabledMounts` SHALL list a state's
authoring mounts after the mounts its lists grant.

In every other respect an authoring mount SHALL be decided as a governed mount is: the kernel SHALL
block a call under one the active state does not have with `mount.not-allowed`, naming the
`authoring` key as what opens it; a write from a state that says `authoring: read` SHALL be blocked
with `mount.read-only`, naming that key; a write into one the host serves read-only SHALL stay
`zone.read-only`; a denial SHALL be `mount.forbidden`; and listings SHALL carry no entry under one
the state does not have. A write there SHALL still be checked against the state's `tools` rules. A
grader's calls and a code state's script calls SHALL be decided on their own state's key.

A call on runtime authority SHALL be decided on the key of the state it is made for, exactly as
that state's own call is: no grant names an authoring mount, so nothing about one is decided
workflow-wide. A `file` value SHALL name a path in an authoring mount only in a state whose own
`authoring` key reads it and that no denial closes, and no other state's key SHALL open it.
`WorkflowMachine.workflowGrantedMounts` SHALL never list an authoring mount and
`workflowMountWritable` SHALL answer `false` for one.

The "Current state" block SHALL name an authoring mount the state reaches among its mounts, with
the state's own posture and a note that it holds the workspace the agent is authored in.

#### Scenario: Closed without the key

- **WHEN** the table declares `agent` an authoring mount, state `report` carries no `authoring` key
  and the model calls `read_file` on `agent/AGENTS.md`
- **THEN** the call is blocked with `mount.not-allowed`, and the reason says a state whose spec says
  `authoring` reaches it

#### Scenario: Read does not write

- **WHEN** state `inspect` says `authoring: read`, state `improve` says `authoring: read_write`, and
  the model in `inspect` calls `write_file` on `agent/AGENTS.md`
- **THEN** the call is blocked with `mount.read-only`, naming `authoring: read`

#### Scenario: Read and write

- **WHEN** state `improve` says `authoring: read_write`, the host serves `agent` writable and the
  model calls `edit_file` on `agent/workflows/order-lookup/workflow.yaml`
- **THEN** the call is allowed, subject to the state's `tools` rules

#### Scenario: A mounts grant opens nothing

- **WHEN** a state lists `agent` in `mounts.allow` with `access: read_write` and carries no
  `authoring` key
- **THEN** a read under `agent/` is blocked with `mount.not-allowed`

#### Scenario: A denial beats the key

- **WHEN** a state says `authoring: read_write` and its `mounts.forbid` names `agent`
- **THEN** a read under `agent/` is blocked with `mount.forbidden`

#### Scenario: A file value from a state without the key

- **WHEN** state `work` carries no `authoring` key, another state of the workflow says
  `authoring: read`, and the model in `work` sets a `file` variable to
  `agent/workflows/order-lookup/workflow.yaml`
- **THEN** the value is refused, saying state `work` does not have the mount, and the same value is
  accepted in the state that carries the key

## MODIFIED Requirements

### Requirement: A governed mount is reachable only where the acting state enables it

A mount the host declares governed (`MountSpec.governed`) SHALL be reachable from a state only when
that state enables it: the union of the state's `mounts.allow` and the root's `mounts.allow_always`,
minus what `mounts.forbid_always` or the state's `mounts.forbid` names. An ungoverned mount SHALL be
reachable in every state unless a `forbid` names it. An authoring mount SHALL be governed by the
state's `authoring` key instead of these lists (see "An authoring mount is reachable only where the
acting state's authoring key asks"). One resolution
(`WorkflowMachine.enabledMounts(state, prefixes)`) SHALL be the single answer every governed reader
consults: the kernel's mount rule, the middleware's listing redaction, prompt disclosure and
`validate`.

A grant SHALL also decide **what** the state may do there: a governed mount is writable in a state
only when the host declared it writable, some grant of the machine's own spec asks
`access: read_write` for it, and no applicable grant narrowed it to `access: read`
(`WorkflowMachine.mountWritable(state, name, prefixes)`, the second reader beside the enabled set).
The host's posture is the ceiling: `access: read_write` opens nothing the wiring serves read-only.
A narrowing at either level holds, so no narrower level widens it back. One workflow's `read_write`
never widens another's bare grant of the same route, though one table serves both.

The kernel SHALL block a file tool call — `read_file`, `ls`, `glob`, `grep`, `write_file`, `edit_file`
and every sandbox tool call on the same origins the skill rule governs — whose canonical path falls
under a mount the active state does not enable, in every state whatever it allows, evaluated among the
safety rules after the zone rules so a write into a hidden read-only mount is still refused as
read-only, the more useful reason. A refusal SHALL distinguish its cause — `mount.forbidden` when a
list denies the name (naming the workflow that denied it when the denial is inherited),
`mount.not-allowed` when nothing enabled it, and `mount.read-only` when the state has the mount
but a grant narrowed it to reads or no grant of the workflow asks to write it, saying which — and SHALL name the mount and say the state does not have it,
never that the path is missing. A write into a mount the **host** serves read-only SHALL stay
`zone.read-only`, so a refusal names the level an author would fix: the wiring or the grant. A
grader's calls and a code state's script calls SHALL be decided on the enabled mounts and access of
their own state, exactly as the agent's are in that state.

Listing results SHALL be redacted to the state's enabled mounts: an `ls`, `glob` or `grep` result
handed to the model, to a grader or to a script SHALL carry no entry under a mount the state does
not enable, the workspace root listing included, so no caller is shown a directory it then cannot
read. Every call SHALL still be decided by the kernel whether or not the mount was listed.

#### Scenario: A governed mount is hidden where nothing enables it

- **WHEN** the table governs `catalogs/eu`, state `intake` does not enable it and the model calls
  `read_file` on `catalogs/eu/skus.csv`, `ls` on `/`, and `grep` over `/`
- **THEN** the read is blocked with `mount.not-allowed`, the root listing shows no `catalogs/eu`
  entry, and the grep result carries no match under it

#### Scenario: The same mount is served where a state enables it

- **WHEN** state `triage` declares `mounts: { allow: [catalogs/eu] }`
- **THEN** in `triage` the same read succeeds, `ls /` lists `catalogs/eu/`, and a write there is
  refused with `zone.read-only`

#### Scenario: A grant narrows a writable mount to reads

- **WHEN** the table mounts `shared` writable and governed, state `edit` enables it as
  `{ mount: shared, access: read_write }` and state `review` enables it as
  `{ mount: shared, access: read }`
- **THEN** a write in `edit` succeeds, the same write in `review` is blocked with
  `mount.read-only` naming the mount, and `review` still reads and lists it in full

#### Scenario: A forbid says so

- **WHEN** the root declares `mounts: { forbid_always: [reference] }` and the model reads
  `reference/rates.csv`
- **THEN** the call is blocked with `mount.forbidden`, naming `reference` and the denying workflow

#### Scenario: An ungoverned mount needs no grant

- **WHEN** the table mounts `skills/` ungoverned and a state declares no `mounts` block
- **THEN** reads and listings under `skills/` are governed only by the skill rules, as today

#### Scenario: Undisclosed mount still governed

- **WHEN** the model calls `read_file` on a path under a governed mount that was redacted from its
  listing
- **THEN** the kernel blocks it with the mount rule's message, whether or not the listing showed it

#### Scenario: A write no grant of the workflow asks for is refused

- **WHEN** the table mounts `exports` writable and governed, and the workflow grants it only bare
- **THEN** a write under `exports/` is blocked with `mount.read-only`, naming the mount and saying
  no grant of this workflow asks for `access: read_write`

#### Scenario: An automated state is held to its own state's mounts

- **WHEN** the table governs `catalogs/eu`, only state `triage` enables it, and the script of code
  state `screen-request` and the grader of grader state `review-enrichment` each read
  `catalogs/eu/skus.csv` and list `/`
- **THEN** both reads are blocked with `mount.not-allowed`, and neither listing shows a
  `catalogs/eu` entry

### Requirement: The authoring backend is never served inside a session

The runtime SHALL read `workflows/` (specs, `WORKFLOW.md`, code-state scripts, cases) through the
authoring backend — `authoring` at assembly, else the custom `backend`, else a `FilesystemBackend`
over the workspace root — and that prefix SHALL have no route in the agent's workspace composite: a
file tool call on it resolves in the session's own folder, finds no authored content, receives no
governance message, and the root listing shows no entry. A mount table declaring the prefix as a
key SHALL fail assembly with `MountCollisionError` naming the prefix, what it holds and the
`authoring` option; a writable mount served by the same backend as the authoring backend SHALL fail
assembly with `AuthoringBackendExposedError`, unless the mount is declared an authoring mount (see
"An authoring mount is reachable only where the acting state's authoring key asks"). A `script`- or `runtime`-origin call whose path
canonicalizes under the prefix SHALL be blocked with `zone.governance-plane`, naming the tool, path
and prefix, in every state whatever it allows.

The set of authoring prefixes SHALL remain a set, though it now holds one member: the classification
is the contract and its cardinality is incidental. Of the machine, the agent SHALL know what the
prompt renders and nothing else. Of an automated state, that is at most its slug: as the target of
an edge out of the active state, or as the state a runtime note names. It SHALL never be a grader's
`instructions` or `model`, nor a code state's `script` path or source, and no tool SHALL read
either, except under an authoring mount in a state whose own `authoring` key reads it.

#### Scenario: Spec unreadable by the model

- **WHEN** the model calls `read_file` on `workflows/order-lookup/workflow.yaml`
- **THEN** no authored content is returned and the result reports the file as absent, with no governance message

#### Scenario: Mounting the prefix is refused

- **WHEN** a consumer supplies a mount at `/workflows/`
- **THEN** assembly throws `MountCollisionError` naming specs, code-state scripts and cases, and the `authoring` option

#### Scenario: A former prefix is ordinary content

- **WHEN** a consumer supplies a mount at `/subagents/`
- **THEN** the mount is accepted and served as ordinary agent-visible content, because no part of the
  runtime reads that prefix

#### Scenario: A code state's script reads the authoring prefix

- **WHEN** a code state's script calls `tools.readFile("workflows/other/workflow.yaml")` or
  `tools.readFile("workflows/order-lookup/scripts/check-refund.js")`
- **THEN** both calls fail with `zone.governance-plane` and a reason naming `workflows/`
