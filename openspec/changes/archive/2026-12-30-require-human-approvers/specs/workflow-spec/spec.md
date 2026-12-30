## MODIFIED Requirements

### Requirement: State keys

Each state SHALL accept exactly: `type` (`agent`, the default, `human`, `grader` or `code`),
`title` (non-empty string), `instructions`, `summary` (a one-line authoring and host label,
rendered into no part of the prompt unless the spec declares `settings.wholeGraph: true`, where
the workflow map carries it), `evidence` (list of paths),
`approvers` (list of strings naming who decides at a human state, where lint requires it: see
"Human-state rules are split between schema and lint"; presented to a reviewer and otherwise
uninterpreted),
`triggers`, `script` (a code state's script path), `budget`, `model` (a non-empty model id the
state's model calls run on — the agent's turns, or a grader's calls), `on_error` (a state slug),
`tools` (`allow`, `forbid`), `skills` (`allow`, `forbid`), `mounts` (`allow`, `forbid`),
`requires` (list of variable names), `locks` (list of variable names the state owns), `metadata`
(the loose, runtime-inert host slot), and `transitions`. `grader` and `code` states are
**automated states**: the runtime runs one on entry with no model call of the session's agent (see
`automated-states`). Which of these keys each type reads is held by lint (see "Keys a state type
never reads are lint errors"). A bare `done:` (YAML `null`) SHALL be read as an empty state —
terminal, `agent`, with the workflow-wide grant only.

#### Scenario: Unknown state type

- **WHEN** a state declares `type: wait`, `type: workflow` or `type: hook`
- **THEN** loading fails naming the type and the four accepted kinds, `agent`, `human`, `grader`
  and `code`

#### Scenario: Every state type loads

- **WHEN** a spec declares an `agent` state, a `human` state, a `grader` state with
  `instructions` and a transition, and a `code` state with `script: scripts/check.js`
- **THEN** it loads clean and each state's type survives on the parsed spec

#### Scenario: A state's metadata is accepted and inert

- **WHEN** a state declares `metadata: { x: 120, y: 340 }`
- **THEN** it loads clean, the block survives on the parsed state, no part of it is rendered into
  the prompt, and it takes no part in governance, routing or the spec hash

#### Scenario: A state's summary reaches no model call

- **WHEN** two workflows without `settings.wholeGraph` differ only in that one declares `summary` on every state and the other
  declares none
- **THEN** every model call of both sees byte-identical prompt text, and the summaries survive on
  the parsed spec for hosts and authors to read

#### Scenario: The workflow map carries each state's summary

- **WHEN** a spec declares `settings: { wholeGraph: true }` and state `identify-case` declares
  `summary: Route the request to exactly one path.`
- **THEN** the workflow map's line for `identify-case` carries that summary verbatim

#### Scenario: A state's governance blocks accept their own keys and no others

- **WHEN** a state declares `tools: { allow: [...], forbid: [...] }`,
  `skills: { allow: [...], forbid: [...] }` and `mounts: { allow: [...], forbid: [...] }`
- **THEN** each loads under the strict schema, while a root-level key on a state
  (`tools: { allow_always: [...] }`, `skills: { forbid_always: [...] }`,
  `mounts: { allow_always: [...] }`) is a load error naming the key and its path

#### Scenario: A state's mounts block is part of the machine

- **WHEN** two specs differ only in one state's `mounts.allow`
- **THEN** their spec hashes differ, and a session pinned to one keeps its mount governance when
  the other is published

#### Scenario: A state's model is an id string

- **WHEN** a state declares `model: small-model`
- **THEN** it loads clean and the id survives on the parsed state, while `model: ""` and
  `model: 3` are load errors naming `states.<slug>.model`

#### Scenario: A state stays strict otherwise

- **WHEN** a state declares an undefined key that is not `metadata` (for example `position:`)
- **THEN** loading fails naming the key and its path

#### Scenario: Routing context advisory

- **WHEN** an `agent` state with several transitions declares no `instructions`
- **THEN** the lint warns, because the agent has nothing telling it how to classify the request
  before it routes; a human or grader state without instructions is a lint error instead, and a
  code state routes by its script

#### Scenario: Singular trigger is not a state key

- **WHEN** a state declares `trigger: chat`
- **THEN** loading fails naming the unrecognized key `states.<slug>.trigger` and its path

### Requirement: Human-state rules are split between schema and lint

A `type: human` state parks the session for a person's decision, so it SHALL declare
`instructions` describing the decision, `approvers` naming who decides (at least one entry that is
not blank), at least one transition, at most one transition of each
labeled `type` (`approve`/`reject`/`refine`), and no transition to itself. These SHALL be
**lint errors**: the runtime tolerates them and the spec still loads, while `archmax validate`
fails on them. The shape rules a human state shares with every state — the `type` enum, the
transition `type` enum, an existing `to`, a non-empty `description` on every transition of a
state that is not an agent state — remain schema errors. On a human state the description is the decision's button label for a person, so a
human state's decision button labels are guaranteed by the schema rather than by lint. The
decision record SHALL be built from the state's `title`, `instructions`, declared `evidence`
(leading, deduplicated with any evidence the advancing call attached) and its transitions'
`to`/`description`/`type`.

#### Scenario: Human state without a button label

- **WHEN** a `type: human` state declares a transition without a `description`
- **THEN** loading fails under the strict schema, addressed to that transition's `description`
  and naming it the label of the person's button, even when it is the state's only transition
  and the target is an agent state that declares `instructions`

#### Scenario: A leftover hook key on a human state

- **WHEN** a `type: human` state declares `after: { rubric: { instructions: … } }`
- **THEN** loading fails with the standard unrecognized-key diagnostic naming `after` and its
  path, as it does on every state type, and no human-state lint is reported for it

#### Scenario: Human state with nowhere to route

- **WHEN** a `type: human` state declares no transitions
- **THEN** the spec loads, and `archmax validate` reports an error that the state must declare at
  least one outgoing transition the person can route to

#### Scenario: Human state that names nobody

- **WHEN** a `type: human` state declares no `approvers`, `approvers: []` or `approvers: [" "]`
- **THEN** the spec loads and the state parks as usual, and `archmax validate` reports an error at
  `states.<slug>.approvers` saying that the state must name who decides
