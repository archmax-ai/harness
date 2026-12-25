## RENAMED Requirements

- FROM: `### Requirement: A state declares its authoring access`
- TO: `### Requirement: A workflow declares its authoring access`

## MODIFIED Requirements

### Requirement: Root keys

The spec root SHALL accept exactly: `title` (string, a human label — the workflow's identity
is its directory slug), `instructions` (non-empty string of standing guidance rendered into
the system prompt for the whole session), `disabled` (boolean), `runtime`,
`settings`, `tools` (`allow_always`, `forbid_always`), `skills` (`allow_always`, `forbid_always`),
`mounts` (`allow_always`, `forbid_always`), `authoring` (`read` or `read_write`), `tests`,
`metadata`, and `states` — a mapping of state slug to state, which SHALL be present and non-empty. A spec with no `instructions` SHALL
load with a lint warning that the workflow ships no standing guidance. There SHALL be no root
`triggers`: a trigger is declared on the state it enters. There SHALL be no root `extensions`
block: it held only the custom hook kinds, which no longer exist. There SHALL be no root `budget`:
a budget is a state's, and a turn is bounded by LangGraph's recursion limit (see the `runtime`
capability).

#### Scenario: Empty states rejected

- **WHEN** a spec declares no `states`, or `states: {}`
- **THEN** loading fails with "Machine spec is missing or has empty 'states'"

#### Scenario: metadata is a recognized root key; rubrics, triggers and extensions are not

- **WHEN** a spec declares `metadata:` at the root
- **THEN** it is accepted, and a misspelling (`metadatas:`) is a load error naming the key and its
  path

- **WHEN** a spec declares `rubrics:`, `triggers:` or `extensions: { hooks: [audit] }` at the root
- **THEN** loading fails naming the unrecognized key: grading is a grader state on the graph, a
  trigger is declared on the state it enters, and there is no extensions block

#### Scenario: The root governance blocks accept their own keys and no others

- **WHEN** a spec declares `tools: { allow_always: [...], forbid_always: [...] }`,
  `skills: { allow_always: [...], forbid_always: [...] }` and
  `mounts: { allow_always: [...], forbid_always: [...] }`
- **THEN** each loads under the strict schema, while a state-level key at the root
  (`tools: { allow: [...] }`, `skills: { forbid: [...] }`, `mounts: { allow: [...] }`) is a load
  error naming the key and its path

#### Scenario: The retired governance spellings are load errors

- **WHEN** a spec declares a root `policy:` block, or a root `skills: { allow: [...] }`
- **THEN** loading fails naming the unrecognized key and its path, as every retired spelling in this
  schema does — denial is declared beside the grant it overrides (`tools.forbid_always`,
  `skills.forbid_always`), and there is one skills model rather than a ceiling and a grant

#### Scenario: A root budget is a load error

- **WHEN** a spec declares `budget: { maxModelCalls: 80 }` at the root
- **THEN** loading fails with `Unrecognized key: "budget"`, and `archmax validate` fails with the
  same error

### Requirement: A workflow declares its authoring access

The spec root MAY carry `authoring: read` or `authoring: read_write`, saying the workflow works on
the workspace its agent is authored in: the agent's `AGENTS.md`, its workflows and its skill
bundles, served by the host's authoring mounts (see `workspace-and-sessions`). Any other value SHALL
be a load error naming the two accesses. The key SHALL exist at the root only: `authoring` on a
state is an unrecognized-key load error.

The key SHALL hold in every state of the workflow. Without it no state SHALL reach an authoring
mount. `read` SHALL read them and SHALL NOT write them; `read_write` SHALL also write them where the
host serves them writable. No `mounts` list SHALL open an authoring mount, at the root or on a
state. A state SHALL close one for itself with `mounts.forbid`, as it closes any mount.

`archmax validate`, given the host's mount table, SHALL report:

- an **error** for a `mounts.allow_always` or `mounts.allow` entry that names an authoring mount,
  naming the `authoring` key as the way to reach it;
- a warning for an `authoring` key that opens nothing: a table that declares no authoring mount, or
  a `mounts.forbid_always` that names every one;
- a warning for `authoring: read_write` where every authoring mount `forbid_always` leaves is served
  read-only;
- a warning for a `mounts` denial naming an authoring mount in a workflow without the key.

A workspace whose only governed mounts are authoring mounts SHALL NOT draw the warning for a spec
with no root `mounts` block.

#### Scenario: The key loads at the root

- **WHEN** a spec declares `authoring: read_write` at its root
- **THEN** the spec loads and `WorkflowMachine.authoringAccess` answers `read_write`, and `undefined`
  for a spec without the key

#### Scenario: An unknown access is refused

- **WHEN** a spec declares `authoring: write`
- **THEN** loading fails, naming `read` and `read_write`

#### Scenario: A state has no such key

- **WHEN** a state declares `authoring: read`
- **THEN** loading fails with an unrecognized key

#### Scenario: A mounts grant naming an authoring mount

- **WHEN** the host's table declares `agent` an authoring mount and a state lists it in `mounts.allow`
- **THEN** `validate` reports an error at that list, saying no list opens it and naming the
  `authoring` key

#### Scenario: A key with nothing to open

- **WHEN** a spec declares `authoring: read` and the host's table declares no authoring mount
- **THEN** `validate` reports a warning at `authoring`

#### Scenario: A workflow-wide denial takes back what the key opens

- **WHEN** a spec declares `authoring: read` and `mounts.forbid_always` names every authoring mount
- **THEN** `validate` reports a warning at `authoring`, while one state's `mounts.forbid` draws none
