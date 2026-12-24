## MODIFIED Requirements

### Requirement: Evidence attached to a transition

`archmax_advance` SHALL accept an optional `evidence` list of workspace-relative paths only when `to`
is a human state; on another target a non-empty list SHALL be refused recoverably before the
transition is attempted. Each path SHALL be classified through the kernel's zone table with the
assembly's mounts: readable paths (scratchpad, other session paths, read-only mounts, offload areas)
are accepted; one that escapes the workspace, addresses a runtime-internal area or is empty after
canonicalization is refused naming it; more than 20 paths SHALL be refused. A path under a mount the
attaching state does not reach (`WorkflowMachine.mountReachable`: a governed mount no list enables
there, an authoring mount in a workflow without the `authoring` key, or a mount a `mounts` denial
names) SHALL be refused naming the mount and the state, so a person is shown nothing the state was
kept from. Accepted paths SHALL be stored canonically, de-duplicated, and carried into the park
record after the state's declared `evidence`.

#### Scenario: Evidence into a human state

- **WHEN** the agent advances into `refund-review` with `evidence: [scratchpad/refund.json]` and the
  state declares `evidence: [scratchpad/policy.md]`
- **THEN** the park record's evidence is `[scratchpad/policy.md, scratchpad/refund.json]`

#### Scenario: Evidence under a mount the state does not have

- **WHEN** the table governs `reference`, state `draft` is not granted it, and the agent in `draft`
  advances into `refund-review` with `evidence: [reference/prices.csv]`
- **THEN** the call is refused, naming the mount and saying state `draft` does not have it, and the
  position is unchanged

#### Scenario: Evidence toward another target is refused

- **WHEN** the agent advances into a grader state with `evidence: [scratchpad/reply.md]`
- **THEN** the call is refused, saying the target is not a human state, and the position is unchanged
