## ADDED Requirements

### Requirement: A state declares its authoring access

A state MAY carry `authoring: read` or `authoring: read_write`, saying it works on the workspace its
agent is authored in: the agent's `AGENTS.md`, its workflows and its skill bundles, served by the
host's authoring mounts (see `workspace-and-sessions`). Any other value SHALL be a load error naming
the two accesses. The key SHALL exist on a state only: `authoring` at the spec root is an
unrecognized-key load error.

A state's own key SHALL be the whole of its access. A state without the key SHALL reach no authoring
mount. A state that says `read` SHALL read them and SHALL NOT write them, whatever any other state
of the workflow says. A state that says `read_write` SHALL also write them where the host serves
them writable. No `mounts` list SHALL open an authoring mount, at the root or on a state, and no key
at the root SHALL grant it to every state.

`archmax validate`, given the host's mount table, SHALL report:

- an **error** for a `mounts.allow_always` or `mounts.allow` entry that names an authoring mount,
  naming the `authoring` key as the way to reach it;
- a warning for a state whose `authoring` key opens nothing: a human state, where no agent acts,
  a table that declares no authoring mount, or a `mounts` denial that names every one;
- a warning for `authoring: read_write` where every authoring mount no denial takes from the state
  is served read-only;
- a warning for a `mounts.forbid` naming an authoring mount in a state without the key.

A workspace whose only governed mounts are authoring mounts SHALL NOT draw the warning for a spec
with no root `mounts` block.

#### Scenario: The key loads on a state

- **WHEN** a state declares `authoring: read_write`
- **THEN** the spec loads and `WorkflowMachine.authoringAccess` answers `read_write` for that state
  and `undefined` for a state without the key

#### Scenario: An unknown access is refused

- **WHEN** a state declares `authoring: write`
- **THEN** loading fails, naming `read` and `read_write`

#### Scenario: The root has no such key

- **WHEN** a spec declares `authoring: read` at its root
- **THEN** loading fails with an unrecognized key

#### Scenario: A mounts grant naming an authoring mount

- **WHEN** the host's table declares `agent` an authoring mount and a state lists it in `mounts.allow`
- **THEN** `validate` reports an error at that list, saying no list opens it and naming the
  `authoring` key

#### Scenario: The key on a human state

- **WHEN** a `type: human` state declares `authoring: read`
- **THEN** `validate` reports a warning at `states.<slug>.authoring`, saying no agent acts there

#### Scenario: A key with nothing to open

- **WHEN** a state declares `authoring: read` and the host's table declares no authoring mount
- **THEN** `validate` reports a warning at `states.<slug>.authoring`
