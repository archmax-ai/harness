## Context

An authoring mount serves the workspace an agent is authored in. Since 2.10.0 a state's own
`authoring` key opens it, so that the set of states able to change the agent is what the spec says.

## Goals / Non-Goals

**Goals:** one place that says what a workflow may do to its agent; the same two grains every other
mount has; no change for a host's mount table.

**Non-Goals:** a second spelling on a state. Two places would need a rule for which one wins, and a
reader would have to look at both.

## Decisions

- **Root only, with denial as the state's grain.** A state that must not have the files names the
  mount in `mounts.forbid`. That keeps what the state key protected (a reporting state cannot write)
  without a second key. *Rejected:* the key at both levels with the state narrowing. It says nothing
  `forbid` does not, except "this state may only read", which a state gets by forbidding its writing
  tools.
- **Runtime authority is decided workflow-wide.** Nothing about an authoring mount was decided
  workflow-wide while the key was a state's, so runtime calls borrowed the state's verdict. With a
  root key they follow the rule every governed mount follows, and the special case goes.
- **A child session answers to its own workflow's key.** The machine that decides is the child's, so
  a caller's `read_write` opens nothing for the workflow it calls.
- **No alias.** The state key fails as an unrecognized key, which names the key and the state. The
  authoring skill's diagnostics say where it went.

## Risks / Trade-offs

- A spec written for 2.10.0 with the state key stops loading → the load error names the key and its
  path, and the changelog and the diagnostics table say what to write.
- The key now reaches every state of the workflow → `mounts.forbid` closes it where it is not
  wanted, and the host's own posture stays the ceiling.
