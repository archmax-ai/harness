## Context

The runtime keeps `workflows/**` away from the agent on purpose: a session that could read its
spec would read the criteria it is graded against, and one that could write it would edit the
machine that governs it. Mount governance already decides, per state, which host-declared folders
a state reaches. A self-improving loop needs the opposite of the isolation for a few named states.

## Goals / Non-Goals

**Goals:**

- A state says in one place whether it reads or writes the agent's own files.
- The states that can change the agent are exactly the states the spec marks.
- The host keeps deciding which backend serves the files, and so what a write means.
- No second enforcement path: the kernel, redaction and prompt keep one source for what a state
  reaches.

**Non-Goals:**

- No default authoring mount. A zero-config workspace serves none, as it serves no governed mount.
- No publish or apply step in the harness. A host that serves a draft applies it itself.
- No change to how the runtime reads specs, scripts and cases.

## Decisions

**A key of its own, on the state.** Granting the files through `mounts.allow` would inherit the
mount rule that a write is asked of the workflow: a bare grant in one state writes when another
state asks `read_write`. That rule suits data folders and is wrong here. `authoring` is read per
state and never widened by another state. A root key was left out for the same reason: it would
reintroduce the question of which level wins, and a workflow has few states that author.

**The host declares a mount, the spec declares the key.** An authoring mount is a route in the
mount table like any other, marked `authoring: true`. That keeps the division the table already
has: the consumer owns the backend, the key and the write ceiling; the spec owns which states
reach it. The alternative, routing the authoring backend into the workspace automatically, fails
for a host whose runtime reads a published copy while states edit a draft, and for a filesystem
root that also holds `sessions/` and `.env`.

**Governed, with a different enabling key.** Authoring mount names are also in
`MountPrefixes.governed`, so everything that hides a governed mount (the static prompt section,
listing redaction, the kernel's closed-by-default rule) hides this one without a change. Only
`WorkflowMachine` knows the difference: `enabledMounts` adds a table's authoring mounts where
`authoringAccess(state)` is set and drops them from what `mounts` lists can grant, and
`mountWritable` answers from the state's key alone.

**Runtime authority follows the state too.** A call the runtime makes for a state (the read
behind a `file` value, the copy of a child's `file` return) is decided workflow-wide for a
governed mount: outside the state's surface, never outside its workflow's grants. An authoring
mount has no workflow-wide grant to decide on, and deciding on "some state says `authoring`"
would let a state without the key hand on a file of the workspace because another state, even
one never entered, carries it. So the kernel holds such a call to the state it is made for,
with the verdict that state's own call gets. `workflowGrantedMounts` never names an authoring
mount.

**Evidence is held to the attaching state's mounts.** An advance's `evidence` was checked by
zone alone, so a state could put a file from a mount it does not have in front of an approver.
The check now asks `WorkflowMachine.mountReachable`, the answer the kernel's mount rule uses,
for every mount kind: the documented rule was already "a path the agent can read".

**The consumer chooses the key.** A fixed root name would have saved the `MountPrefixes.authoring`
list, but a host that already shows the agent's files under a path of its own to other tools needs
the same path here.

**`MountPrefixes.authoring` is optional on the type.** Consumers build `MountPrefixes` by hand for
`mountNameOf` and the machine readers. A required field would fail their typecheck and, in plain
JavaScript, throw inside `mountWritable`. Absent reads as none; `resolveMounts` always sets it.

**A `mounts` grant naming an authoring mount is an error.** The state would reach less than the
document says, which is the case `validate` already treats as an error for an unknown mount name.

## Risks / Trade-offs

- A host serves the live files, and a state with `read_write` changes what sessions run, its
  own included: the runtime reads the workspace as it goes, so the next turn loads the edited
  spec and a code state runs the edited script. → The host chooses the backend; the guide says
  so and recommends a draft unless that is what the host wants.
- A workspace wider than the three authored roots is mounted (session folders, `.env`). → The
  guide says to serve a view holding `AGENTS.md`, `workflows/` and `skills/` only. The harness does
  not police the content of a mount, here or elsewhere.
- An author expects `mounts.allow` to work. → `validate` errors and names the key; the kernel's
  refusal names it too.

## Migration Plan

None. Additive: no existing spec carries the key and no existing table the flag.
