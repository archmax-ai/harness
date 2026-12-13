## MODIFIED Requirements

### Requirement: Settings, tests, runtime and metadata

`settings` SHALL accept `model` (a non-empty model id every state of this workflow runs on),
`timeoutMs` (default 15000 ms for sandbox execution),
`memoryLimitBytes`, `maxPtcCalls` (integer at least 0, or `null`), `maxResultChars` and
`wholeGraph` (boolean, default `false`: whether the prompt carries the workflow map, see the
`runtime` capability), and no other key; omitted fields take the runtime default. `settings` SHALL NOT accept `prompt_cache`: prompt caching
is configured on the endpoint, not in the spec. Summarisation is Deep Agents' own at its defaults:
`settings` SHALL accept no key that configures it, and a `context` key SHALL fail loading as an
unrecognized key. `tests` SHALL
accept `maxConcurrency` (positive integer; a value above 1 is a document-level error because
cases run sequentially), `caseTimeoutMs`, and, under the key `judge: { model?, modelOptions? }`,
the model a case's `grade` assertion scores with, which `settings.model` SHALL NOT change and
which no grader state runs on. `runtime` SHALL accept `engine` and `version` (string or
number), preserved verbatim; omitted, the contract is `archmax-harness@3`, and a contract
outside the supported set (`archmax-harness@3` only) is a `validate` error and an assembly
failure. `metadata` SHALL be a loose mapping of host data, accepted at the spec root and on
every state: preserved on the parsed spec, never read by the runtime, never rendered into the
prompt, taking no part in governance, routing or validation, and excluded from the spec hash,
so a canvas edit mints no new spec version. Everywhere else the root stays strict, and there is
no `extensions` block.

#### Scenario: Unsupported runtime contract

- **WHEN** a spec declares `runtime: { engine: other-engine, version: "1" }`
- **THEN** `archmax validate` reports an unsupported contract naming the supported set, and
  assembly fails closed

#### Scenario: A retired contract version is refused

- **WHEN** a spec declares `runtime: { engine: archmax-harness, version: 2 }` or `version: 1`
- **THEN** `archmax validate` reports an unsupported contract naming `archmax-harness@3` as the
  supported set, and assembly fails closed; a spec with no `runtime` block resolves to
  `archmax-harness@3`

#### Scenario: The workflow map is opt-in

- **WHEN** a spec declares `settings: { wholeGraph: true }`
- **THEN** it loads clean and the setting survives on the parsed spec, while `wholeGraph: "yes"`
  is a load error naming `settings.wholeGraph`, and a spec without the key renders no map

#### Scenario: No context bound is declared in settings

- **WHEN** a spec declares `settings: { context: { limit: 60000, keep: 15000 } }`
- **THEN** loading fails naming the unrecognized key `context` under `settings`

#### Scenario: No governance key hides in settings

- **WHEN** a spec declares `settings: { forbid_tools: [...] }`
- **THEN** loading fails naming the unrecognized key: tool and skill governance is declared only in
  the `tools` and `skills` blocks

#### Scenario: Prompt caching is not a setting

- **WHEN** a spec declares `settings: { prompt_cache: { enabled: true } }`
- **THEN** loading fails naming the unrecognized key `prompt_cache`

#### Scenario: The workflow model and the grader's model are separate

- **WHEN** a spec declares `settings: { model: small-model }` and `tests: { judge: { model: judge-model } }`
- **THEN** the workflow's turns and its grader states run on `small-model`, and every case
  `grade` assertion is scored on `judge-model`

#### Scenario: Metadata is inert at every position

- **WHEN** a spec carries `metadata` at the root and on two states
- **THEN** it loads clean, every block survives on the parsed spec, the prompt carries none of
  them, and the spec hash equals that of the same spec without them

#### Scenario: Arbitrary contents accepted

- **WHEN** a `metadata` block carries nested mappings, arrays, numbers, booleans and strings
- **THEN** none of it is shape-checked and no diagnostic is produced

### Requirement: State keys

Each state SHALL accept exactly: `type` (`agent`, the default, `human`, `grader` or `code`),
`title` (non-empty string), `instructions`, `summary` (a one-line authoring and host label,
rendered into no part of the prompt unless the spec declares `settings.wholeGraph: true`, where
the workflow map carries it), `evidence` (list of paths),
`approvers` (list of strings, presented to a reviewer and otherwise uninterpreted),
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
