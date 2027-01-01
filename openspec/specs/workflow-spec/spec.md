# workflow-spec Specification

## Purpose

Define `workflow.yaml` — the declarative spec a workflow is authored in — and what
The archmax harness does with it: the two files of a workflow, the one strict schema every key is held
to, the cross-references the runtime cannot run without, the advisories `archmax validate`
adds, how triggers wire sessions into start states, how session variables are named,
seeded, referenced and gated, and how a trigger's `requires`/`returns` signature holds at a
session's boundary and across a sub-workflow call.

## Requirements

### Requirement: A workflow is two files, and only one of them is the spec

A workflow SHALL be authored under `workflows/<slug>/` as `workflow.yaml` — a pure YAML
mapping that is the sole machine source, read through the authoring backend — plus an
optional `WORKFLOW.md` holding plain Markdown prose that the runtime appends to the system
prompt after the graph section it renders from the spec. `WORKFLOW.md` SHALL never be a
machine source: a YAML frontmatter block in it beside `workflow.yaml` is a load error of kind
`competing-machines`. A missing `workflow.yaml` is a `missing` load issue; one that does not
parse to a YAML mapping is `not-a-mapping`. Loading SHALL be implemented once
(`loadMachineSpec`) and shared by assembly and `archmax validate`, so both report the same
problem for the same file. `createAgent` SHALL fail closed with `WorkflowLoadError` when the
named workflow has no usable spec, rather than running an ungoverned agent.

#### Scenario: Prose is appended, not parsed

- **WHEN** a workflow directory holds a valid `workflow.yaml` and a prose-only `WORKFLOW.md`
- **THEN** the machine is built from `workflow.yaml` alone and the prose is appended to the
  system prompt after the rendered graph section

#### Scenario: Frontmatter beside the spec is an error

- **WHEN** `WORKFLOW.md` begins with a `---`-delimited frontmatter block next to `workflow.yaml`
- **THEN** loading reports a `competing-machines` error naming both files and directing the
  author to remove the frontmatter, the spec is unusable, and `archmax validate` reports the
  same error against `WORKFLOW.md`

#### Scenario: Missing or malformed spec fails assembly closed

- **WHEN** `workflow.yaml` is absent, or exists but is not a YAML mapping
- **THEN** `createAgent` throws `WorkflowLoadError` naming the workflow and the path, and
  `archmax validate` reports an error for the same reason

### Requirement: One strict schema defines the spec

`workflow.yaml` SHALL be defined by a single Zod schema (`src/machine/spec-schema.ts`) from
which the exported TypeScript types are inferred. Every object in it SHALL be strict except
the documented loose slots (a `states.<slug>.triggers.<id>` declaration, and `metadata` at the
root and on a state): an unrecognized key at any level is a load error naming the key and its
dotted path (`states.review.transtions`). Document-level rules (`refineSpec`) SHALL run only
once the shape holds, and the same `parseMachineSpec` SHALL back loading and `archmax validate`,
so a spec that validates cleanly loads and a spec that fails to load fails `validate` with the
same message. When the shape holds but a document-level rule fails, the typed spec SHALL still
be handed to the lint so one dangling target does not hide every advisory behind it. The machine
SHALL expose a stable content hash of the governing spec — every key except `metadata` at the
root and on a state, serialized with sorted object keys and ordered arrays — written into a
session's first checkpoint and its `_specs/<hash>.json` snapshot; any governing edit changes it,
including an edit to a grader state's `instructions` or to a code state's `script`, and a
cosmetic one (key order, whitespace, `metadata`) does not.

A retired key SHALL be diagnosed as exactly what it is — an unrecognized key at its path — with
no mapping to its replacement. The schema carries no memory of a former spelling, so `editor`,
a root `name`, a root `triggers`, a root `extensions`, a state's `trigger`, and a state's
`before` and `after` are reported the way a typo is.

#### Scenario: A misspelled key is caught with its path

- **WHEN** a state declares `transtions:` or a spec declares `tools: { allows: [] }`
- **THEN** loading fails with an error naming the unrecognized key and its path, and
  `archmax validate` reports the identical diagnostic

#### Scenario: A retired key is caught the same way

- **WHEN** a spec declares `editor:`, a root `name:`, a root `triggers:`, a root `extensions:`, a
  state's `trigger:`, or a state's `before:` or `after:`
- **THEN** loading fails with the same unrecognized-key diagnostic naming the key and its path,
  carrying no suggestion of a replacement

#### Scenario: Structural checks are not hand-written

- **WHEN** a value has the wrong type, a required field is missing, or an enum member is unknown
- **THEN** the diagnostic comes from the schema, addressed by key path, in `validate` and at
  load alike

#### Scenario: An automated state's definition is part of the hash

- **WHEN** two specs differ only in a grader state's `instructions`, or only in a code state's
  `script`
- **THEN** their spec hashes differ, while two specs differing only in a state's `metadata` hash
  equal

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

### Requirement: State keys

Each state SHALL accept exactly: `type` (`agent`, the default, `human`, `grader` or `code`),
`title` (non-empty string), `instructions`, `summary` (a one-line authoring and host label,
rendered into no part of the prompt unless the spec declares `settings.wholeGraph: true`, where
the workflow map carries it), `evidence` (list of paths),
`approvers` (list of strings naming who decides at a human state, where lint requires it: see
"Human-state rules are split between schema and lint"; presented to a reviewer and otherwise
uninterpreted),
`triggers`, `script` (a code state's script path), `budget`, `model` (the model the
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

### Requirement: Slugs are identity, titles are labels

A state's key in `states` SHALL be its slug — the only token that resolves it, in `to`,
`on_error`, the `to` passed to `archmax_advance` (by the agent, a grader or a code state's
script), events, artifacts and case assertions. A workflow's slug SHALL be its
`workflows/<slug>/` directory name and the CLI argument. A trigger id SHALL be the key of a
`states.<slug>.triggers` entry, and a trigger SHALL have no key of its own anywhere else in the
document. State and workflow slugs SHALL take the shape `^[a-z0-9]+(-[a-z0-9]+)*$`
(`SLUG_PATTERN`), enforced by `archmax validate` as an error (empty key reported as a missing
identity, nonconforming key as a shape error); the loader and the runtime SHALL treat a slug as
opaque so a nonconforming slug still runs. A `title` on the root or a state SHALL be
presentational only: never unique, never a routing target, rendered beside the slug in the graph
section and carried in a human state's decision record.

Per-node host data SHALL live on the node — a state's own `metadata` — rather than in a
root-level table keyed by state slug, so a renamed state carries its host data with it and no
second reference to the former slug is left behind.

#### Scenario: Title is not a target

- **WHEN** the agent passes a state's `title` as `archmax_advance`'s `to`
- **THEN** the transition is refused as an undeclared target (`transition.no-edge`)

#### Scenario: Nonconforming slugs reported statically

- **WHEN** a spec declares states keyed `Identify Case`, `snake_case` or `double--hyphen`, or
  the workflow directory is `order_lookup`
- **THEN** `archmax validate` reports an error for each naming the kebab-case shape, and the
  workflow still loads and runs

#### Scenario: Renaming a state carries its host data

- **WHEN** a state's slug is renamed and its `metadata` block moves with it
- **THEN** the spec loads clean and nothing outside that state's mapping refers to the former slug

#### Scenario: A trigger id is a key, never a slug

- **WHEN** a state keyed `intake` declares `triggers: { slack-message: … }`
- **THEN** `slack-message` is a trigger id and `intake` a state slug, and neither the trigger
  nor the declaration carries a key anywhere else in the document

### Requirement: Transitions, terminal states and error routes

A state's `transitions` SHALL be a list of `{ to, description?, type? }` where `to` names a
declared state, `description` is a string, and `type` is one of `approve`, `reject`, `refine`,
`none`. The description is the only thing the agent is told about the edge (see the `governance`
capability), and at a human state it is also the decision's button label. A non-string
`description` SHALL be a load error. An absent, empty or whitespace-only one makes the edge
**undescribed**, which SHALL load only where nothing is chosen by it: the edge is the **single**
transition of an **agent** state that declares non-blank `instructions`, and it leads into
**another agent** state. Every other undescribed edge SHALL be a load error addressed to
`states.<slug>.transitions.<index>.description`, which names the edge, saying why this edge needs
one and what to write: the state has several transitions, and the agent chooses between them by
their descriptions; the state is a human state (the description is the person's button label), a
grader state (the grader chooses by the descriptions) or a code state (the description is what a
reader of the spec and the trail goes by); the target is a human, grader or code state, to which
the edge hands the session; the edge leads back into its own state; or the state declares no
`instructions`, which are the undescribed edge's whole condition. A target's `instructions`
SHALL never stand in for a description. A state with no transitions SHALL be terminal: the
session completes when the state's work finishes there — the agent's last turn in an agent state,
the script's return in a code state — and `archmax_advance` is not disclosed or offered in it.
`on_error`, when declared, SHALL name a declared state; a state's failure (an exhausted budget, or
an automated state that errors, times out or finishes without deciding) routes there, and a state
without one ends the session rejected. Transitions carry no preconditions of their own: an edge is
decided only by its existence and the state's `requires`, whoever takes it.

#### Scenario: A lone edge between agent states may go undescribed

- **WHEN** an agent state with `instructions` declares `transitions: [{ to: send }]`, or a
  `description` that is empty or whitespace-only, and `send` is an agent state
- **THEN** the spec loads, and the agent is told to take the edge as soon as the state's
  instructions are done, without asking anyone whether to move on

#### Scenario: Missing description rejected where an edge is chosen

- **WHEN** an undescribed edge is one of its state's two or more transitions, leaves a human,
  grader or code state, enters a human, grader or code state, leads back into its own state, or
  leaves a state with no `instructions`
- **THEN** loading fails with one error addressed to that transition's `description` field, saying
  why this edge needs a description and what to write instead

#### Scenario: A non-string description rejected

- **WHEN** a transition's `description` is a number or a list
- **THEN** loading fails with an error addressed to that transition's `description` field, on
  whichever edge it is

#### Scenario: Dangling targets rejected

- **WHEN** a transition's `to` or a state's `on_error` names a state that does not exist
- **THEN** loading fails with an error addressed to that field naming the undefined state

#### Scenario: Advance guard without an edge

- **WHEN** a state's `tools.allow` grants `archmax_advance` with `args: { to: [x] }` and
  declares no transition to `x`
- **THEN** `archmax validate` warns that the runtime will block the transition

#### Scenario: An automated state's failure takes the error route

- **WHEN** a code state declaring `on_error: escalate` has a script that throws
- **THEN** the session moves to `escalate`; with no `on_error`, the session ends rejected

#### Scenario: An edge into a grader needs a description like any other

- **WHEN** an agent state declares `transitions: [{ to: review-enrichment }]`, where
  `review-enrichment` is a grader state with `instructions`
- **THEN** loading fails with the same error as for an edge into any other state, addressed to that
  transition's `description`, and `archmax validate` fails with the same error

#### Scenario: A code state's own edges need descriptions

- **WHEN** a code state declares `transitions: [{ to: answer }, { to: decline }]`, neither carrying a
  `description`
- **THEN** loading fails with one error per edge, addressed to
  `states.<slug>.transitions.0.description` and `states.<slug>.transitions.1.description`, although
  the state's script chooses the edge itself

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

### Requirement: Budgets

A state's `budget` SHALL accept `timeoutMs` and `maxParks`, each a positive integer when present
and unbounded when absent, and no other key: `budget.maxTurns` is an unknown key and a load error.
In an agent state, `timeoutMs` bounds a model call in the state and `maxParks` counts the state's
`archmax_wait` parks. In a grader state, `timeoutMs` bounds the grader's whole run. No budget
counts model calls: how many a turn makes, and how many a grader's run makes, is bounded by
LangGraph's recursion limit (see the `runtime` capability). A `budget.maxParks` on a grader and
any `budget` on a code state are lint errors (see "Keys a state type never reads are lint
errors"). Exhausting either budget fails the state, which routes through `on_error` when declared
and otherwise rejects the session. A budget SHALL be declared only on a state; the spec root
carries none (see "Root keys").

#### Scenario: Non-positive budget rejected

- **WHEN** a state declares `budget: { maxParks: 0 }` or a non-integer value
- **THEN** loading fails with "must be a positive number" addressed to that field

#### Scenario: A turn count is not a budget

- **WHEN** a state declares `budget: { maxTurns: 8 }`
- **THEN** loading fails with `Unrecognized key: "maxTurns"` addressed to `states.<slug>.budget`,
  and `archmax validate` fails with the same error

#### Scenario: A grader's timeout bounds the run

- **WHEN** a grader state declares `budget: { timeoutMs: 30000 }` and its grader has not decided
  30 seconds after it started
- **THEN** the grader's run fails, and the failure routes through the state's `on_error` when
  declared and otherwise rejects the session

### Requirement: Allow entries and the tools blocks

An entry in any of the four tools lists SHALL be a tool name string or a mapping. The lists are
`tools.allow` and `tools.forbid` on a state, `tools.allow_always` and `tools.forbid_always` at the
root, and an entry's mapping form is
`{ tool, args?, paths?, connection?, source? }`: `args` maps an argument name (dotted paths
allowed) to a glob or list of globs — the entry's **argument guards** — and `paths` is
shorthand for `args: { file_path: … }`. `source` is a free-form string the runtime preserves and
does not read. `connection` is a free-form string the runtime preserves, and reads only for a tool
the host declares to take a connection: there it names the connection the entry is about (see the
`governance` capability, "Tools declare the argument that carries their connection"). In a **forbid** entry only, the tool MAY be `*`, meaning every
tool except `archmax_advance` (see the `governance` capability, "Workflow and state denials"):
`{ tool: "*", paths: [logs/**] }` denies every other tool on those globs. A forbid or
`forbid_always` entry naming `archmax_advance` without argument guards SHALL be a document-level
error whose message points to `transitions` (and to a state without them, which is terminal) as
the way to restrict movement; a guarded one, `{ tool: archmax_advance, args: { to: [review] } }`,
is accepted. `*` in an `allow`
entry SHALL be a document-level error, since a wildcard grant is not a thing this governance has.

`tools.allow_always` SHALL be the workflow-wide grant when it is declared, an empty list included:
the tools it lists, with their guards, in every state, and nothing else. When the key is absent, the
workflow-wide grant SHALL be the **default tools** (`ls`, `read_file`, `write_file`, `edit_file`,
`glob`, `grep`, `copy_file`, `move_file`, `remove_file`, `write_todos`, `archmax_eval`,
`archmax_run`), unconstrained. A declared list SHALL replace the default tools, never add to them.
A state with no `tools` block permits the workflow-wide grant only. A state entry naming a tool the
workflow grants narrows it there (`{ tool: archmax_run, paths: [skills/x/scripts/**] }`), and a state
entry naming a default tool that a declared `allow_always` omits grants it in that state. A default
tool listed in `allow_always`, bare or guarded, SHALL be an ordinary grant and draw no warning. In
a grader or code state the workflow-wide grant SHALL leave out the tools that state type withholds
(`STATE_TYPE_TOOLS[type].withheld`: `write_todos`, `archmax_eval`, `archmax_run`, `archmax_wait`
and `archmax_reset`), whether they arrive as default tools or are listed in a declared
`allow_always` (see the `governance` capability).

A workflow that declares `tools.allow_always` and names none of the default tools there or in any
state's `tools.allow` SHALL draw one lint warning. The warning SHALL name the default tools and say
that a declared `allow_always` replaces them.

**Denial and grant compose by one rule: deny beats allow, and no narrower level widens a denial.**
`tools.forbid_always` SHALL block its entries in every state, ahead of every grant, consumer rule
and argument guard. A state's `tools.forbid` SHALL block its entries in that state, subtracting from
every grant that would otherwise reach it — the workflow-wide grant, the state's own `allow`, and
the host's always-on tools alike. These four lists SHALL be the whole of tool governance: there
SHALL be no `policy` block, and no other key SHALL grant or deny a tool.

Every `${{…}}` reference in a guard SHALL be structurally valid — `${{name}}` or `${{name.path}}`
with a valid variable name and no empty segment — as a document-level error. See the `governance`
capability for enforcement.

#### Scenario: Malformed guard reference

- **WHEN** a guard glob contains `${{}}`, `${{ .id }}` or `${{From-Email}}`
- **THEN** loading fails naming the entry's key path and the required form, and no path segment
  beyond the name is checked

#### Scenario: Scratchpad-only narrowing

- **WHEN** a state allows `write_file` with `file_path: [scratchpad/refund.json]` and nothing
  else, or `tools.allow_always` lists the same entry
- **THEN** the lint warns, at the entry's key path, that `scratchpad/**` writes are permitted
  wherever the tool is granted, so the entry does not constrain where inside `scratchpad/` the write
  lands

#### Scenario: A state's forbid beats the workflow's grant

- **WHEN** the root declares `tools: { allow_always: [write_file] }` and state `route` declares
  `tools: { forbid: [write_file] }`
- **THEN** `write_file` is blocked in `route`, is not disclosed there, and is still granted in every
  other state

#### Scenario: A wildcard forbid denies a path to every tool

- **WHEN** the root declares `tools: { forbid_always: [{ tool: "*", paths: [logs/**] }] }`
- **THEN** every tool is blocked on a path under `logs/`, reads included, in every state — and a
  wildcard in an `allow` entry is a load error

#### Scenario: A state cannot widen a workflow denial

- **WHEN** the root declares `tools: { forbid_always: [send_email] }` and a state declares
  `tools: { allow: [send_email] }`
- **THEN** the call is blocked in that state, and `validate` reports that the allow entry grants
  nothing

#### Scenario: Absent allow_always grants the default tools

- **WHEN** the root declares `tools: { forbid_always: [archmax_reset] }` and no `allow_always`
- **THEN** every state is granted the default tools, unconstrained, and the lint reports nothing
  about them

#### Scenario: A default tool listed in allow_always is a grant, not a warning

- **WHEN** the root declares `tools: { allow_always: [read_file, { tool: write_file, paths: ["reports/**"] }] }`
- **THEN** `archmax validate` reports no warning for either entry, `read_file` is granted in every
  state, and `write_file` is granted in every state on `reports/**` only (and in `scratchpad/`)

#### Scenario: A declared allow_always that grants no default tool

- **WHEN** the root declares `tools: { allow_always: [] }` and no state's `tools.allow` names a
  default tool
- **THEN** the lint warns once at `tools.allow_always`, naming the default tools and saying that a
  declared list replaces them — and it does not warn once any state's `tools.allow` or the root list
  names one of them

#### Scenario: A bare forbid entry naming the advance fails loading

- **WHEN** a state declares `tools: { forbid: [archmax_advance] }`, or the root declares
  `tools: { forbid_always: [archmax_advance] }`
- **THEN** loading fails naming the entry, and the message says that `transitions` decide where a
  state may move and that a state without them is terminal, while
  `tools: { forbid_always: [{ tool: archmax_advance, args: { to: [review] } }] }` loads

### Requirement: Skills blocks

Every skills list SHALL contain skill slugs only — bundle directory names in kebab-case, never
paths or globs. The lists are `skills.allow_always` and `skills.forbid_always` at the root, and
`skills.allow` and `skills.forbid` on a state. There SHALL be exactly one skills model: a root
`skills.allow` is an unrecognized-key load error, and no list is a ceiling over another.

`skills.allow_always` SHALL enable its slugs in **every** state of the workflow, and a state's
`skills.allow` SHALL **add to** it — the enabled set of a state is the union of the state's own list
and the root's always-on list, in that order, mirroring `tools.allow` composing with
`tools.allow_always`. A state's list is itself a grant.

Denial mirrors the grant, and beats it. `skills.forbid_always` SHALL put its slugs out of reach of
the whole workflow: no state enables one, whatever any list names. A state's `skills.forbid` SHALL
remove its slugs from that state's enabled set, subtracting from the workflow's `allow_always` and
from the state's own `allow` alike. Both SHALL resolve through the one enabled-set resolution the
runtime uses, so the kernel's skill rule, prompt disclosure and the `archmax_run` listing redaction
follow without a second answer; a refusal caused by a forbid SHALL say so rather than report the
slug as merely not enabled.

An absent list SHALL mean the same as an empty list at every level, so no skill is ever enabled
without a list naming it, matching `tools.allow`, where a state without a list gets the workflow-wide
grant only. An empty `allow` SHALL NOT act as a denial.

`archmax validate` SHALL report a slug no source provides (error, naming the known slugs) under
every key, and:

- a slug named both in the root's `allow_always` and in a state's `allow` SHALL be a warning (the
  state entry grants nothing the workflow had not already given);
- a state's `allow: []` beside a non-empty `allow_always` SHALL be a warning that an empty state
  list subtracts nothing and that `skills.forbid` is what subtracts;
- a `forbid` entry for a slug nothing would have enabled where it applies SHALL be a warning that
  the entry governs nothing;
- a `forbid_always` slug that some list also grants SHALL be a warning that the grant reaches
  nothing;
- for a spec with no root `skills` block at all in a workspace that serves bundles: one warning that
  the workflow can reach none of them (naming them), pointing at `skills.allow_always` as the key to
  add; any root `skills` block SHALL silence it — `allow_always: []` included — since the spec has
  then stated its workflow-wide grant deliberately.

All SHALL use the same registry and enabled-set resolution the runtime uses.

#### Scenario: Path-shaped entry rejected

- **WHEN** a state declares `skills: { allow: ["skills/order-data/**"] }`, or the root declares
  `skills: { forbid_always: ["skills/order-data/**"] }`
- **THEN** loading fails stating that entries are skill slugs, not paths or globs

#### Scenario: The retired ceiling is a load error

- **WHEN** a spec declares a root `skills: { allow: [order-data] }`
- **THEN** loading fails naming the unrecognized key; the identical resolution is
  `skills: { allow_always: [] }` with the state lists the ceiling stood over

#### Scenario: An always-on grant reaches a state that names nothing

- **WHEN** the root declares `skills: { allow_always: [order-data] }` and state `lookup` declares no
  `skills` block
- **THEN** `order-data` is enabled in `lookup`, and `validate` reports no warning about either

#### Scenario: An empty always-on list makes state lists the grant

- **WHEN** the root declares `skills: { allow_always: [] }` and state `read` declares
  `skills: { allow: [order-data] }`
- **THEN** `read` enables `order-data` and `validate` reports no error: a state's list is a grant,
  and there is no ceiling to climb past

#### Scenario: A state's forbid subtracts from the workflow's grant

- **WHEN** the root declares `skills: { allow_always: [order-data] }` and state `route` declares
  `skills: { forbid: [order-data] }`
- **THEN** `order-data` is not enabled in `route`: a read inside the bundle is refused with a reason
  saying the state forbids it, the slug is absent from that state's prompt, and `ls skills/` there
  does not list it — while every other state still has it

#### Scenario: An empty state list subtracts nothing, and the diagnostic says what does

- **WHEN** the root declares `skills: { allow_always: [order-data] }` and state `route` declares
  `skills: { allow: [] }`
- **THEN** `order-data` is still enabled in `route`, and `validate` warns that an empty state list
  subtracts nothing and that `skills: { forbid: [order-data] }` is what removes it

#### Scenario: A workflow-wide skill denial binds every state

- **WHEN** the root declares `skills: { allow_always: [order-data], forbid_always: [order-data] }`,
  or a state names a slug the root forbids
- **THEN** no state enables it, the deny winning in both spellings, and `validate` warns that the
  grant reaches nothing

#### Scenario: A state adds to the always-on grant

- **WHEN** the root declares `skills: { allow_always: [order-data] }` and state `review` declares
  `skills: { allow: [refund-policy] }`
- **THEN** `review` enables both, the state's own slug first, and no other state enables
  `refund-policy`

#### Scenario: Naming a slug at both levels is inert

- **WHEN** the root declares `skills: { allow_always: [order-data] }` and a state declares
  `skills: { allow: [order-data] }`
- **THEN** the state enables `order-data` once and `validate` warns that the state entry grants
  nothing the workflow had not already given

#### Scenario: Absent block enables nothing

- **WHEN** a workflow declares no root `skills` block, or a state declares no `skills` block while
  the root grants nothing always-on
- **THEN** the state's enabled set is empty — the spec loads without error and the skill is simply
  not enabled there

#### Scenario: A workflow that can reach no bundle is told once

- **WHEN** the sources provide `order-data` and `refund-policy` and the spec declares no root
  `skills` block
- **THEN** `archmax validate` reports one warning naming both bundles as unreachable from this
  workflow and naming `skills.allow_always` as the key to add — and reports none at all when the
  spec declares any root `skills` block, `allow_always: []` included

#### Scenario: One workflow is not warned about another's bundles

- **WHEN** a workspace serves `order-data`, `refund-policy` and `order-enrichment`, and a workflow
  declares `skills: { allow_always: [order-data] }`
- **THEN** `archmax validate` reports no skills warning: the registry is workspace-wide while
  enablement is per workflow

### Requirement: Mounts blocks

Every mounts list SHALL name mounts only — the keys of the host's mount table with their
slashes stripped (`reference`, `catalogs/eu`, `AGENTS.md`), never globs. A **grant** entry
(`mounts.allow_always`, `mounts.allow`) SHALL accept either a bare name or
`{ mount: <name>, access: read | read_write }`; a **denial** entry (`mounts.forbid_always`,
`mounts.forbid`) SHALL accept a name only, since a denial is total and has no access to
qualify. The lists are `mounts.allow_always` and `mounts.forbid_always` at the root, and
`mounts.allow` and `mounts.forbid` on a state. There SHALL be exactly one mounts model, the
model `skills` uses: a root `mounts.allow` is an unrecognized-key load error, and no list is a
ceiling over another.

A mount SHALL be **governed** when the host declares it so (`MountSpec.governed`, see
`workspace-and-sessions`), and ungoverned otherwise. `mounts.allow_always` SHALL enable its
governed mounts in **every** state, and a state's `mounts.allow` SHALL **add to** it — the
enabled set of a state is the union of the state's own list and the root's always-on list, in
that order. A governed mount no list names SHALL be enabled nowhere. An ungoverned mount SHALL
be enabled in every state without being named, exactly as today, so a spec with no `mounts`
block loads and runs unchanged over any table.

A mount SHALL be readable wherever it is enabled. A governed mount SHALL be writable there
only when all three hold: the host declared it writable, some grant of the workflow's **own**
spec asks `access: read_write` for it (in `mounts.allow_always` or in any state's
`mounts.allow`), and no grant applicable in the state narrowed it to `access: read`. A grant
naming no access SHALL ask for no write: it reaches a write only where a grant of the same
workflow asks for one, so a bare grant in one state and a `read_write` grant in another both
write. A mount belongs to the workflow that grants it. One assembly serves one table to a
session and every child it dispatches, and a route is served writable when any workflow in
that tree asks, so another workflow's `read_write` SHALL NOT widen this one's bare grant. The host's `readOnly` posture SHALL be a **ceiling**:
`access: read_write` on a mount the workspace serves read-only SHALL open nothing and SHALL be
a `validate` warning. `access: read` SHALL be a restriction like every other in this schema —
whichever level asks for it gets it, and no narrower level SHALL widen it back — so a state
cannot re-open a mount the workflow narrowed. An ungoverned mount SHALL take the host's posture
in every state, carrying no grant to ask for a write; only an `access: read` narrows it.

Denial mirrors the grant, and beats it. `mounts.forbid_always` SHALL put its names out of reach
of the whole workflow, governed or not. A state's `mounts.forbid` SHALL remove its names from
that state's enabled set, subtracting from the workflow's `allow_always`, from the state's own
`allow`, and from an ungoverned mount's standing visibility alike. Both SHALL resolve through
the one enabled-set resolution the runtime uses, so the kernel's mount rule, listing redaction,
prompt disclosure and `validate` follow without a second answer; a refusal caused by a forbid
SHALL say so rather than report the mount as merely not enabled.

`archmax validate` SHALL report a name no mount of the table carries (error, naming the mounts
the table declares) under every key, and:

- a name in a grant list that is not governed SHALL be a warning that the entry grants nothing
  (an ungoverned mount is visible everywhere already);
- a name both in the root's `allow_always` and in a state's `allow` SHALL be a warning that the
  state entry grants nothing the workflow had not already given, unless the state entry narrows
  the root's grant to `access: read` or asks `access: read_write` of a mount the root grants
  bare;
- a state's `allow: []` beside a non-empty `allow_always` SHALL be a warning that an empty state
  list subtracts nothing and that `mounts.forbid` is what subtracts;
- a `forbid` entry for a name nothing would have enabled where it applies SHALL be a warning
  that the entry governs nothing;
- a `forbid_always` name that some list also grants SHALL be a warning that the grant reaches
  nothing;
- an `access: read_write` on a mount the table serves read-only SHALL be a warning that the
  entry opens nothing, the host's write posture being the ceiling;
- a state `tools.allow` path entry under a governed mount the state does not enable SHALL be a
  warning that the grant reaches nothing;
- for a spec with no root `mounts` block at all in a workspace whose table declares governed
  mounts: one warning that the workflow can reach none of them (naming them), pointing at
  `mounts.allow_always` as the key to add; any root `mounts` block SHALL silence it —
  `allow_always: []` included.

#### Scenario: Glob-shaped entry rejected

- **WHEN** a state declares `mounts: { allow: ["reference/**"] }`
- **THEN** loading fails stating that entries are mount names, not globs

#### Scenario: An access on a denial entry is a load error

- **WHEN** a state declares `mounts: { forbid: [{ mount: reference, access: read }] }`
- **THEN** loading fails naming the entry, because a denial is total; and
  `mounts: { allow: [{ mount: reference, access: write }] }` fails naming the two accepted
  values, `read` and `read_write`

#### Scenario: The ceiling spelling is a load error

- **WHEN** a spec declares a root `mounts: { allow: [reference] }`
- **THEN** loading fails naming the unrecognized key

#### Scenario: An always-on grant reaches a state that names nothing

- **WHEN** the table governs `reference`, the root declares `mounts: { allow_always: [reference] }`
  and state `lookup` declares no `mounts` block
- **THEN** `reference` is enabled in `lookup`, and `validate` reports no warning about either

#### Scenario: A state adds to the always-on grant

- **WHEN** the table governs `reference` and `catalogs/eu`, the root declares
  `mounts: { allow_always: [reference] }` and state `triage` declares
  `mounts: { allow: [catalogs/eu] }`
- **THEN** `triage` enables both, and no other state enables `catalogs/eu`

#### Scenario: A governed mount no list names is enabled nowhere

- **WHEN** the table governs `catalogs/eu` and no list names it
- **THEN** no state enables it: reads under it are refused, it is absent from every listing and
  every prompt

#### Scenario: An ungoverned mount stays visible without a block

- **WHEN** the table mounts `skills/` and `AGENTS.md` ungoverned and the spec declares no `mounts`
  block
- **THEN** every state reads both, exactly as before the block existed

#### Scenario: A state may read a mount it may not write

- **WHEN** the table mounts `shared` writable and governed, the root declares
  `mounts: { allow_always: [{ mount: shared, access: read_write }] }` and state `review` declares
  `mounts: { allow: [{ mount: shared, access: read }] }`
- **THEN** `review` reads `shared/**` and its listing there is complete, a write there is
  refused naming the mount and the access, and every other state still writes it

#### Scenario: A narrowing at the root binds every state

- **WHEN** the root declares `mounts: { allow_always: [{ mount: shared, access: read }] }` and
  state `edit` declares `mounts: { allow: [{ mount: shared, access: read_write }] }`
- **THEN** no state writes `shared/**`: read-only is a restriction, and the narrower level does
  not widen it back

#### Scenario: The host's posture is the ceiling

- **WHEN** the table mounts `reference` read-only and a grant declares
  `{ mount: reference, access: read_write }`
- **THEN** writes there are still refused, and `validate` warns that the entry opens nothing
  because the host serves the mount read-only

#### Scenario: A state's forbid subtracts an ungoverned mount

- **WHEN** the table mounts `reference` ungoverned and state `route` declares
  `mounts: { forbid: [reference] }`
- **THEN** `route` cannot read `reference/**`, its listing there is empty, and every other state
  still reads it

#### Scenario: A workflow-wide mount denial binds every state

- **WHEN** the root declares `mounts: { allow_always: [reference], forbid_always: [reference] }`,
  or a state names a mount the root forbids
- **THEN** no state enables it, and `validate` warns that the grant reaches nothing

#### Scenario: Naming a mount at both levels is inert

- **WHEN** the root declares `mounts: { allow_always: [reference] }` and a state declares
  `mounts: { allow: [reference] }`
- **THEN** the state enables `reference` once and `validate` warns that the state entry grants
  nothing the workflow had not already given

#### Scenario: A grant on an ungoverned mount is inert

- **WHEN** the table mounts `skills/` ungoverned and a state declares
  `mounts: { allow: [skills] }`
- **THEN** the spec loads and `validate` warns that the entry grants nothing, since the mount is
  visible everywhere already

#### Scenario: A name the table does not carry is an error

- **WHEN** a list names `refrence`
- **THEN** `validate` reports an error naming the mounts the table declares

#### Scenario: A path grant under an unenabled mount is inert

- **WHEN** the table governs `reference`, state `route` does not enable it, and `route` declares
  `tools: { allow: [{ tool: read_file, paths: ["reference/**"] }] }`
- **THEN** `validate` warns that the grant reaches nothing in that state

#### Scenario: A workflow that can reach no governed mount is told once

- **WHEN** the table governs `reference` and `catalogs/eu` and the spec declares no root `mounts`
  block
- **THEN** `archmax validate` reports one warning naming both as unreachable from this workflow and
  naming `mounts.allow_always` as the key to add — and reports none at all when the spec declares
  any root `mounts` block, `allow_always: []` included

#### Scenario: A bare grant reads a mount no grant of the workflow asks to write

- **WHEN** the table mounts `exports` writable and governed, and the workflow grants it only as a
  bare name
- **THEN** every state reads `exports/**`, a write there is refused `mount.read-only` saying no
  grant of this workflow asks for `access: read_write`, and the prompt lists `exports/` as
  read-only

#### Scenario: A caller and its child each answer for their own grants

- **WHEN** workflow A grants `exports` as `{ mount: exports, access: read_write }`, and workflow B,
  which A dispatches, grants it bare
- **THEN** A writes `exports/**` and B is refused `mount.read-only`, its prompt listing `exports/`
  as read-only; and with the grants swapped, B writes and A is refused

#### Scenario: One workflow's grants write together

- **WHEN** state `draft` grants `exports` bare and state `publish` grants it
  `{ mount: exports, access: read_write }`
- **THEN** both states write `exports/**`

### Requirement: Governance diagnostics for denial

`archmax validate` SHALL report, from the same kernel the runtime uses:

- a state that both grants and denies the same tool or skill — a **warning**, because the denial
  wins and the grant governs nothing;
- a `forbid` or `forbid_always` entry for a tool or slug that nothing would have granted where it
  applies — a **warning**, because the entry governs nothing.

A bare denial of `archmax_advance` needs no diagnostic here: it is a load error (see "Allow
entries and the tools blocks"), and no `*` entry reaches the advance.

#### Scenario: A grant the state's own denial cancels

- **WHEN** state `draft` declares `tools: { allow: [write_file], forbid: [write_file] }`
- **THEN** `validate` warns that the allow entry governs nothing, and the runtime blocks the call

#### Scenario: A denial with nothing to deny

- **WHEN** a state declares `skills: { forbid: [refund-policy] }` and nothing grants that slug there
- **THEN** `validate` warns that the entry governs nothing

#### Scenario: Forbidding movement strands the graph

- **WHEN** a workflow with two states declares `tools: { forbid_always: [archmax_advance] }`
- **THEN** loading fails before any diagnostic runs, since the entry names `archmax_advance`; and a
  workflow declaring `tools: { forbid_always: ["*"] }` instead loads, gets no stranding error, and
  each non-terminal state can still advance

### Requirement: Settings, tests, runtime and metadata

`settings` SHALL accept `model` (the model every state of this workflow runs on, see "A workflow
and a state may name the model they run on"),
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

### Requirement: A workflow and a state may name the model they run on

A spec SHALL be able to name the model its model calls run on at two positions: `settings.model`
at the root, applying to every state of that workflow, and `model` on a state, applying to that
state's model calls — the agent's turns in an agent or human state, the grader's calls in a
grader state. Each SHALL be either a non-empty string, the **model id**, or a mapping of `id`
(required), `connection` and `reasoningEffort`, each a non-empty string and no other key.
`connection` SHALL name a model connection in the host's environment, and `reasoningEffort` the
effort the model is asked for. Neither form SHALL carry an endpoint, credentials or a sampling
knob: a key for one, like any other unknown key, SHALL be a load error at the declaration,
naming the key and where such configuration belongs. What a
declaration leaves out is the assembly's to fill.

Precedence SHALL be, most specific first: the state's `model`, the spec's `settings.model`, then
whatever the assembly resolved with no id (an explicit `model`, a `modelFactory`, or
`ARCHMAX_MODEL`). The declaration in force SHALL replace a less specific one whole: a state's id
SHALL never be combined with the root's connection or effort. A spec naming neither SHALL behave
exactly as before. A code state makes no model call, so a
`model` on one is a lint error (see "Keys a state type never reads are lint errors").

The id, the connection and the effort SHALL be opaque to the runtime: no allow-list, no provider
inference, no validation beyond the non-empty string, so a new model id needs no SDK release. A
state declaring exactly what `settings.model` declares SHALL be reported as a warning at
`states.<slug>.model`, the string and the mapping of the same id alone being the same declaration.
Neither key SHALL take any
part in governance — naming a model changes which model answers, never which tools or skills a
state may use — and both SHALL be part of the spec hash, because they change what runs.

#### Scenario: A state's model overrides the workflow's

- **WHEN** a spec declares `settings: { model: small-model }` and one state declares
  `model: large-model`
- **THEN** that state's turns run on `large-model`, every other state's turns run on
  `small-model`, and no state runs on `ARCHMAX_MODEL`

#### Scenario: A workflow names a model of another connection

- **WHEN** a spec declares `settings: { model: { id: large-model, connection: reviews,
  reasoningEffort: high } }`
- **THEN** it loads clean, and every state without a `model` runs on that declaration

#### Scenario: A state's declaration replaces the root's whole

- **WHEN** the root declares `{ id: large-model, connection: reviews }` and a state declares
  `model: small-model`
- **THEN** that state's declaration names `small-model` and no connection

#### Scenario: A declaration holds no endpoint and no credentials

- **WHEN** a spec declares `settings: { model: { id: large-model, apiKey: secret } }`, or a mapping
  without an `id`
- **THEN** the spec fails to load with an error at `settings.model` naming `apiKey`, or the missing
  `id`

#### Scenario: The workflow's model overrides the environment

- **WHEN** a spec declares `settings: { model: small-model }`, no state declares a `model`, and
  `ARCHMAX_MODEL` names another id
- **THEN** every state's turns run on `small-model` over the endpoint and credentials
  `ARCHMAX_API_BASE_URL` / `ARCHMAX_API_KEY` configure

#### Scenario: A grader state's model

- **WHEN** a spec declares `settings: { model: small-model }`, grader state `review-enrichment`
  declares `model: careful-model`, and grader state `check-tone` declares none
- **THEN** the `review-enrichment` grader's model calls run on `careful-model` and the `check-tone`
  grader's on `small-model`

#### Scenario: An unknown id is not the schema's business

- **WHEN** a spec names a model id the configured endpoint does not serve
- **THEN** the spec loads clean and `archmax validate` reports nothing, because the id is opaque
  and only the endpoint can judge it

#### Scenario: Only an id, never a block

- **WHEN** a spec declares `model: { id: small-model, temperature: 0.2 }` at either position
- **THEN** loading fails naming the key and its path, directing the author to a model id string;
  sampling is environment and host configuration

#### Scenario: A redundant state model is an advisory

- **WHEN** a state declares the same `model` as the spec's `settings.model`
- **THEN** the spec loads and runs, and the lint warns that the state's declaration changes
  nothing

### Requirement: Disabled

`disabled` SHALL be a boolean; a non-boolean value is a schema error whose message states
the runtime reads it fail-closed. The runtime SHALL read the key as set unless it is absent,
`null` or `false`. A disabled workflow SHALL remain a loadable, validatable machine that
starts no new turn: `archmax run` refuses with `WorkflowDisabledError`, a trigger firing is
rejected at the turn boundary, a delegation to it is refused at call time, `archmax test`
skips its cases, and sessions already parked can still be decided, replied to and delivered
to. `archmax validate` SHALL warn on the disabled workflow and, from the caller's side, warn
on any state that allows `archmax_workflow_<slug>` for a disabled target. `disabled`
participates in the spec hash like every governing key, and the hash is not a resume guard
for flipping it.

#### Scenario: Disabled still validates in full

- **WHEN** a workflow declaring `disabled: true` also transitions to an unknown state
- **THEN** `archmax validate` reports the disabled warning and the dangling-target error

#### Scenario: Non-boolean value

- **WHEN** a spec declares `disabled: "no"`
- **THEN** loading fails, and the message says such a value would be read as disabled

### Requirement: A state's trigger declaration

A state's `triggers:` SHALL be a mapping of trigger id to a **loose** declaration, and SHALL be
the one place a trigger is declared: the key is the id, and the state it is declared on is its
entry state. A state declaring any is a start state for each id, in declaration order, read
through the single interpretation point `stateTriggerIds` — the mapping's keys. A declaration's
value MAY be `null` or empty, which declares the id and nothing more.

A declaration's harness-read keys are: `session` (a dotted path over the firing's variables
yielding the session id — first segment a variable name, no empty segment, never
`${{…}}`-wrapped), `message` (such a path, or `false` when firings carry no message),
`connection` (a non-empty string naming something in the host's environment), `description`
(a non-empty string saying, for a caller, what calling this entry does), `requires` and
`returns`. `message` and `connection` are host-resolved: shape-checked, preserved, exposed on
the machine (`messagePathForTrigger`, `connectionForTrigger`) and never acted on by the
runtime. `description` is caller-facing: it SHALL be exposed on the machine through the
trigger's signature, SHALL lead the delegation tool's description for the `manual` trigger
(see `delegation`), and SHALL NOT reach the model of a session started through the trigger —
it describes the entry to whoever calls it, and the session's own brief is its `instructions`.
Any other key SHALL be preserved and reported as a lint warning naming the trigger and the key,
**except** `entry` and `name`, which SHALL be load errors: the state is the entry and the key is
the id, so each has one spelling and nothing to reconcile. Malformed paths, an empty
`connection` and an empty `description` SHALL be errors.

#### Scenario: A trigger is read from the state it enters

- **WHEN** state `intake` declares
  `triggers: { manual: , slack-message: { session: triggers.-1.threadId, piece: slack } }`
- **THEN** its trigger ids are `[manual, slack-message]`, it is the start state for both,
  `slack-message` resolves sessions by `triggers.-1.threadId`, and `piece` is preserved with a
  lint warning naming the trigger and the key

#### Scenario: Malformed paths

- **WHEN** a declaration has `session: "${{conversation_id}}"`, `message: "triggers..text"` or
  `connection: ""`
- **THEN** loading fails naming the trigger and the key, worded for whoever wrote the path

#### Scenario: entry and name are refused

- **WHEN** a declaration carries `entry: intake` or `name: slack-message`
- **THEN** loading fails naming the key and the trigger, stating that the state a trigger is
  declared on is its entry and that the mapping key is its id

#### Scenario: A description is read and never linted

- **WHEN** a `manual` declaration carries `description: "Refund one order and report the amount."`
- **THEN** the spec loads with no lint warning for the key, and the trigger's signature carries
  that description

#### Scenario: An empty description is an error

- **WHEN** a declaration carries `description: "  "`
- **THEN** loading fails naming the trigger and `description`

#### Scenario: A description does not reach the session's model

- **WHEN** a session is started through a trigger declaring a `description`
- **THEN** no model call of that session carries the description text

### Requirement: Start wiring and the reserved manual trigger

`manual` SHALL be the one reserved trigger id: the entry at which a machine is started by the
CLI, an SDK invocation naming no trigger, a host firing that names it, and a delegation from
another workflow. It SHALL be declared like any other trigger — a `manual` key under the
`triggers:` of the state a run starts in. A workflow SHALL declare at least one start state;
a trigger SHALL have at most one entry state, so two states declaring one
id — `manual` or any other — is a
document-level error naming both. The machine's `entry` SHALL be the `manual` start state,
else the first declared start state, else the first state. `resolveTrigger` SHALL default to
`manual` and throw `UnknownTriggerError` (naming the declared triggers) for an id no start
state declares. Every declared trigger SHALL be a start trigger: a trigger that enters no state
cannot be declared, so a host delivering an event into a live session SHALL name that session
(`agent.workflow.send(sessionId, …)`, `archmax deliver <session> --trigger <id>`) or supply a
`sessionPath` on the firing. A trigger's entry applies to a session's first turn; a later turn
continues from the session's retained position unless the current spec no longer declares it.
The archmax harness SHALL NOT listen for events: a firing is always an invocation the host makes, and its
payload arrives as session variables.

#### Scenario: No start state

- **WHEN** no state declares `triggers`
- **THEN** loading fails with "Workflow has no start state"

#### Scenario: Ambiguous manual

- **WHEN** one state declares `triggers: { manual: }` and another `triggers: { manual: , chat: }`
- **THEN** loading fails naming both states

### Requirement: A trigger's signature

A trigger declaration's `requires` and `returns` SHALL each be a list of distinct variable
names, declared on the state the trigger enters, where each entry is either a bare variable
name or an object `{ name, type?, description?, …rules }` naming one: `name` a variable name,
`type` one of the **signature types** `string`, `integer`, `number`, `boolean`, `date`,
`date-time`, `object`, `array` and `file`, `description` a non-empty string saying what the
variable holds for whoever supplies or reads it, and optionally the **rules** its type takes
(see "A signature entry may declare rules"). A bare name and an object with only `name` SHALL
mean the same untyped entry, and one list MAY mix the two spellings. An object entry carrying
any other key SHALL be an error naming the trigger, the entry and the key. Distinctness SHALL be
by name across both spellings. `returns` SHALL NOT name `trigger` (runtime-set and locked) or
`title` (a child's title describes the child; returning it would rename the caller's task).
`requires` MAY name either; a firing supplying `title` seeds it unlocked. A signature declares
the contract a caller relies on — each variable's name, and optionally what kind of value it
holds, what that value must look like and what it is for — and nothing about how a state
produces it, which belongs in the state `instructions` that set it. The machine SHALL expose the
names per trigger (`requiresForTrigger`, `returnsForTrigger`) and the whole normalized signature
per trigger (`signatureForTrigger`: its `description` and both lists as
`{ name, type?, description?, …rules }` objects in declaration order), and every variable a
signature requires SHALL count as declared for the purpose of guard-reference advisories.

#### Scenario: Malformed signature

- **WHEN** a declaration has `requires: "order_id"`, `returns: [risk_level, risk_level]` or
  `returns: [title]`
- **THEN** loading fails naming the trigger and the offending entry, and `archmax validate`
  reports the identical message

#### Scenario: A typed entry is read beside a bare one

- **WHEN** a `manual` declaration has
  `requires: [order_id, { name: due, type: date, description: "The day the refund is due." }]`
- **THEN** the spec loads, `requiresForTrigger("manual")` is `[order_id, due]`, and
  `signatureForTrigger("manual").requires` is `[{ name: order_id }, { name: due, type: date,
  description: "The day the refund is due." }]`

#### Scenario: A file entry is accepted

- **WHEN** a `manual` declaration has `requires: [{ name: invoice, type: file }]` and
  `returns: [{ name: report, type: file, description: "The reconciliation report." }]`
- **THEN** the spec loads and `signatureForTrigger("manual")` carries both entries with type `file`

#### Scenario: An unknown type is refused

- **WHEN** an entry declares `{ name: amount, type: float }`
- **THEN** loading fails naming the trigger, the entry and the accepted types, `file` among them

#### Scenario: One name in both spellings is a duplicate

- **WHEN** a declaration has `returns: [total, { name: total, type: number }]`
- **THEN** loading fails naming the trigger and `total` as listed more than once

#### Scenario: An unknown entry key is refused

- **WHEN** an entry declares `{ name: amount, type: number, default: 0 }`
- **THEN** loading fails naming the trigger, the entry and `default`, and the message lists the
  rule keys among the keys an entry takes

#### Scenario: A ruled entry is read with its rules

- **WHEN** a `manual` declaration has
  `requires: [{ name: invoice, type: file, accept: [.pdf], maxSize: 10MB }]`
- **THEN** `signatureForTrigger("manual").requires` is
  `[{ name: invoice, type: file, accept: [.pdf], maxSize: 10000000 }]`

### Requirement: The signature holds at the session boundary

A session on a trigger declaring `requires` SHALL be refused at the turn boundary — after
this turn's opening variables are built from the host's seeds, the invocation's seeds and
`trigger` — unless every named variable is set and every **typed** named variable holds a value
that conforms to its type, with a message naming the trigger and every missing name, and, for a
non-conforming value, the variable, its declared type and the kind of value that arrived. An
untyped entry SHALL be satisfied by any value, `null` included; a typed entry SHALL NOT be
satisfied by `null`. When a session completes in a terminal state, the runtime SHALL check the
`returns` of the trigger that started the **current turn** and reject the session naming the
state and every unset name, and every typed return whose value does not conform, with its
declared type; a session that parks (a human state, `archmax_wait`) is not checked because it
has not completed. A declared return is an ordinary variable: declaring it creates nothing.

Conformance SHALL be decided by one rule, the same one every other check in this spec and in
`delegation` applies: `string` a JSON string; `integer` a JSON number with no fractional part;
`number` a finite JSON number; `boolean` `true` or `false`; `date` a string that is an RFC 3339
full-date (`YYYY-MM-DD`) naming a real calendar day; `date-time` a string that is an RFC 3339
date-time carrying an offset (`Z` or `±hh:mm`); `object` a JSON object that is not an array;
`array` a JSON array; `file` a string naming a path from the workspace root — after at most one
leading `/`, one or more segments with no empty, `.` or `..` segment, no backslash, no NUL and no
trailing `/`. No value SHALL be coerced: the string `"4"` does not conform to `integer`. The rule
judges a `file` value's shape only; whether a file is there, and whether the session may read
it, is checked where the value crosses a boundary (see "A file value names a file the session
may read").

#### Scenario: Missing required input

- **WHEN** a session starts on a trigger declaring `requires: [order_id]` with no `order_id`
  among its seeds
- **THEN** no model call is made and the session is rejected naming the trigger and `order_id`

#### Scenario: Unset return at completion

- **WHEN** a session on a trigger declaring `returns: [enrichment_file, delayed]` finishes
  having set only `enrichment_file`
- **THEN** the session is rejected naming the terminal state and `delayed`

#### Scenario: A required input of the wrong type

- **WHEN** a session starts on a trigger declaring `requires: [{ name: quantity, type: integer }]`
  with `quantity` seeded as the string `"4"`
- **THEN** no model call is made and the session is rejected naming the trigger, `quantity`,
  `integer` and that a string arrived

#### Scenario: A malformed date is refused

- **WHEN** a trigger declares `{ name: due, type: date }` and the seed is `2026-02-30`
- **THEN** the session is refused naming `due` and `date`

#### Scenario: Null does not satisfy a typed input

- **WHEN** a trigger declares `{ name: approved, type: boolean }` and the seed is `null`
- **THEN** the session is refused naming `approved`

#### Scenario: An untyped input still takes any value

- **WHEN** a trigger declares `requires: [note]` and the seed is `null`
- **THEN** the session starts

#### Scenario: A typed return of the wrong type at completion

- **WHEN** a session on a trigger declaring `returns: [{ name: total, type: number }]` finishes
  with `total` holding the string `"12.50"`
- **THEN** the session is rejected naming the terminal state, `total` and `number`

#### Scenario: A malformed file path does not conform

- **WHEN** a trigger declares `{ name: invoice, type: file }` and the seed is
  `scratchpad/../checkpoints/cp-1.json`, `scratchpad/`, `scratchpad//invoice.pdf`,
  `scratchpad\invoice.pdf` or the empty string
- **THEN** the session is refused naming `invoice` and `file`

#### Scenario: Any root path conforms

- **WHEN** the seed is `skills/billing/assets/invoice.pdf` or `/scratchpad/attachments/invoice.pdf`
- **THEN** the value conforms; whether the session starts depends on the file being there and
  readable

### Requirement: The signature crosses a sub-workflow boundary

The `manual` trigger's signature SHALL also be a workflow's call signature: `requires` names
the arguments an `archmax_workflow_<slug>` call must supply, `returns` what the call's result
carries, and each typed entry's type governs both, one declaration for both ingresses. A child
session's opening variables SHALL be exactly the call's arguments — seeded through the same
construction and name rule a host's `variables` go through, locked (except `title`) — plus the
built-in `trigger`, which reads `manual`; nothing of the caller's store is copied down and no
name is reserved for it. A call missing a required argument, supplying an invalid name, or
supplying a value that does not conform to a typed entry SHALL be refused before the child
runs. A string argument carrying a `${{…}}` reference SHALL be resolved against the
**caller's** variables, verbatim (not glob-escaped), and an unresolvable reference fails the
call closed. An argument that is **exactly one** reference and nothing else SHALL take the
referenced value itself — a number stays a number, a boolean a boolean — while an argument
mixing text with references SHALL be the substituted string. When the child settles, the
runtime SHALL read exactly its declared `returns` out of its settled store into the call's
result and discard the rest; no lock, reseed or value crosses upward otherwise, and nothing
writes a caller variable — an agent that needs the value in one sets it with
`archmax_set_variables`. Dispatch itself — the tool, depth and concurrency bounds, child
sessions — is the `delegation` capability's.

#### Scenario: Only declared returns cross up

- **WHEN** a child finishes with six variables set and its `manual` trigger declares two
  returns
- **THEN** the two reach the caller as the tool result and the caller's own store is unchanged

#### Scenario: Argument reference resolved caller-side

- **WHEN** a script calls the tool with `{ account_id: "${{account_id}}" }` and the caller
  holds `acct-42`
- **THEN** the child is seeded with `account_id: acct-42`; were the reference unset, the call
  would fail naming the argument

#### Scenario: A whole-argument reference keeps its type

- **WHEN** the target declares `requires: [{ name: quantity, type: integer }]` and the call
  passes `{ quantity: "${{count}}" }` while the caller holds `count: 3`
- **THEN** the child is seeded with the number `3` and the call is not refused

#### Scenario: A mixed argument stays a string

- **WHEN** the call passes `{ note: "order ${{order_id}}" }` and the caller holds `order_id: 7`
- **THEN** the child is seeded with the string `order 7`

### Requirement: Variable names and the two reserved variables

A session's variables SHALL form one flat, undeclared namespace: a variable exists when
something sets it, and there is no `variables:` block in the spec. A name SHALL match
`^[a-z][a-z0-9_]*$` (never dotted), checked wherever a name enters — a host seed, a delivery,
a call argument, `requires`/`returns`, and `archmax_set_variables`. Two names are reserved.
`trigger` holds the id of the current turn's arrival, set by the runtime and locked, re-stamped
at every arrival boundary (turn start and delivery), refused to every write, and available
from the turn boundary on, before the start state does anything — a code start state's script
included — so a guard may reference `${{trigger}}` without a seed. `title` is a short label for
the session's task, agent-owned: never locked by any
route (a seed stores it unlocked; `archmax_set_variables` refuses `lock: true` with it),
shape-checked on write (non-empty, single-line, at most 200 characters after trimming, stored
trimmed; a bad seed throws `InvalidTitleError` at the seeding boundary), treated as an opening
label when seeded (it does not overwrite a title the session already holds), and replaced by
a delivery that carries one.

The platform prompt SHALL ask a top-level session to set `title` in its first turn. After that,
it SHALL ask for a rename only when the conversation as a whole has moved to a subject the title
no longer describes. The model SHALL be told to judge this against the whole conversation, not
its latest message: a follow-up, a detail, a correction or a side question on the same subject
keeps the title, and a rename names what the whole conversation is about. The `title` sentence
in a top-level session's `archmax_set_variables` description SHALL set the same bar. A
sub-workflow's child SHALL read neither.

#### Scenario: Invalid name refused at the door

- **WHEN** a seed, a delivery, or a write uses the name `Customer.Id`
- **THEN** it is refused naming the required shape, and a dotted name is told there is no
  sub-path write

#### Scenario: Seeded title yields to an established one

- **WHEN** a host seeds `title: "Inbound refund request"`, the first turn sets `title` to
  `"Refund for order A-1042"`, and a second turn starts with the same seed
- **THEN** `title` still reads `Refund for order A-1042`

#### Scenario: A follow-up keeps the title

- **WHEN** a top-level session's platform prompt and `archmax_set_variables` description are
  rendered
- **THEN** both ask for a rename only when the subject of the whole conversation has changed, and
  the prompt says to judge that against the whole conversation rather than the latest message and
  that a follow-up on the same subject keeps the title

#### Scenario: A code start state reads the trigger

- **WHEN** a code state declaring `triggers: { manual: , email_reply: }` runs as the first step of
  a session started through `email_reply`
- **THEN** its script reads `trigger` as `email_reply`, and a guard in that state referencing
  `${{trigger}}` resolves without a seed

### Requirement: Seeds are locked; locking is monotonic

Every host-supplied variable SHALL be seeded locked (`title` excepted) through one
construction, `buildSeededVariables`, whether it arrives as `createAgent`'s `variables`, a
delivery's variables or a call's arguments, so a guard bound to a seed cannot be invalidated
by the agent. A locked variable SHALL NOT be unlocked, deleted or rewritten by any tool, script
or grader; only a host seeding boundary (a turn start or a delivery) replaces a locked entry,
re-establishing the session's facts, and only `archmax_reset` unlocks one: the locks set with
`archmax_set_variables` (by the agent, a grader or a code state's script), never a host's. A lock
SHALL record whether `archmax_set_variables` set it; a lock recorded without that is a host's.
Variables SHALL be checkpointed with the session and survive transitions,
parks and turn boundaries; successive writes in one state accumulate.

#### Scenario: Delivery re-seeds a locked name

- **WHEN** a delivery into a parked session carries `reply_body` again
- **THEN** the new value replaces the old, stays locked, and the agent still cannot rewrite it

#### Scenario: A reset frees the agent's locks and keeps the host's

- **WHEN** a session seeded `customer_email` (locked by the host), the agent set `case_id` with
  `lock: true`, and the agent then calls `archmax_reset`
- **THEN** `case_id` keeps its value and can be written again, while `customer_email` stays locked

#### Scenario: An automated state cannot rewrite a seed

- **WHEN** a code state's script or a grader calls `archmax_set_variables` for a locked seed
- **THEN** the call is refused naming the variable, and nothing is written

### Requirement: References

A `${{name}}` or `${{name.dotted.path}}` reference SHALL address exactly one value: the first
segment is the variable, each further segment descends one level by own-property lookup
(never `length`, `constructor`, `toString` or `__proto__`), an array is addressed by a
canonical non-negative index or a from-the-end index `-1`, `-2`, … (`-0`, `-01` are keys),
and a miss anywhere is unresolved. A resolved value SHALL be a scalar (string, number,
boolean). In an argument guard the value is glob-escaped so a value of `*` matches only `*`;
in prose and in the agent's own tool arguments it is substituted verbatim. `$${{…}}` SHALL
render the literal text `${{…}}` with no lookup, and substitution is a single pass, never
recursive. Resolution SHALL fail closed: a literal `${{…}}` never reaches a tool or a model. An
unresolvable reference in a **guard** makes the entry match nothing and is a terminal
governance failure (an authoring defect); an unresolvable reference in an **agent-written
argument** is a correctable tool refusal naming the reference and the reason, with no partial
substitution delivered. A grader's tool arguments SHALL be substituted as the agent's are. Calls
a script makes — an agent's `archmax_eval` or `archmax_run` script, or a code state's script —
are not substituted.

#### Scenario: Negative index and prototype guard

- **WHEN** `order.items` holds two entries and references are `${{order.items.-1.sku}}`,
  `${{order.items.-3.sku}}` and `${{tags.length}}`
- **THEN** the first resolves to the last item's `sku` and the other two are unresolved

#### Scenario: Non-scalar in an argument

- **WHEN** `order` holds an object and the agent passes `"${{order}}"`
- **THEN** the call is refused naming the non-scalar result and the session continues

#### Scenario: A code state's script argument is not substituted

- **WHEN** a code state's script calls `tools.read_file({ file_path: "scratchpad/${{case_id}}.json" })`
- **THEN** the argument reaches governance verbatim, with no lookup

### Requirement: The variable tools

`archmax_get_variables` SHALL take optional `name` and `path`; a blank or whitespace-only
argument counts as absent. With no `name` it returns every variable with its value and locked
flag; an unknown `name` is an error naming the set variables; a `path` that does not resolve
is an error rather than the whole value. `archmax_set_variables` SHALL take `variables` (name
to whole value; any JSON value, no sub-path write) and optional `lock`; it creates or replaces
each variable and locks them all when `lock` is true. A call SHALL be refused atomically —
nothing written — when it names no variables, uses an invalid name, targets a locked variable,
targets a variable another state owns (naming that state, so the agent can go back there), locks
`title` or a variable a state owns, or writes a malformed `title`. Both tools SHALL be offered in
every state of every type, terminal states included — to the agent, to a grader and to a code
state's script — with the same arguments and refusals.

#### Scenario: Blank name reads everything

- **WHEN** the agent calls `archmax_get_variables({ name: "" })`
- **THEN** it receives every variable, not an unknown-variable error

#### Scenario: One bad key refuses the call

- **WHEN** one call writes `{ case_id: "K-9", title: "Refund" }` with `lock: true`
- **THEN** neither is written and the reason names `title`

#### Scenario: A write from outside the owner is refused naming it

- **WHEN** state `lookup` declares `locks: [order_id]` and the agent calls
  `archmax_set_variables({ variables: { order_id: "2" } })` in `act`
- **THEN** nothing is written and the reason names `order_id` and `lookup` and says to go back
  there to change it

#### Scenario: An owned variable cannot be made final

- **WHEN** the agent in `lookup`, which owns `order_id`, writes it with `lock: true`
- **THEN** nothing is written and the reason says `lookup` owns `order_id`, so it stays
  changeable there

#### Scenario: A code state's script reads what it wrote

- **WHEN** a code state's script calls `tools.archmax_set_variables({ variables: { case_id: "K-9" } })`
  and then `tools.archmax_get_variables({ name: "case_id" })`
- **THEN** the read returns `K-9`

### Requirement: A state may own variables

A state MAY declare `locks:`, a list of variable names it **owns**. Only the owning state SHALL
write a variable it owns, whenever the session is in it and in any turn, before or after the variable is
set; a write from any other state is refused (see "The variable tools"). Ownership SHALL apply to
any variable, whether or not a guard reads it, and SHALL be read from the spec, never from the
session. Loading SHALL fail when two states own the same variable, when `locks` names `trigger` or
`title`, when it names a variable twice, or when it is declared on a human state, which makes no
tool calls. A variable the host supplies (a seed, a trigger input, a delivered variable) stays
locked and final although a state owns its name; assembly SHALL warn about a seed with an owned
name, and the lint SHALL warn about a trigger's required input with one. A sub-workflow's states
own variables of the child session only.

#### Scenario: The owner decides again after the session goes back

- **WHEN** `lookup` owns `order_id` and sets it to `1`, the session advances to `act`, the person
  names order 2, and the agent advances back to `lookup`
- **THEN** a write of `order_id` in `act` is refused naming `lookup`, the write in `lookup`
  succeeds, and `act`'s guard on `${{order_id}}` admits order 2 once the session is there again

#### Scenario: Two owners fail loading

- **WHEN** `lookup` and `confirm` both declare `locks: [order_id]`
- **THEN** loading fails naming `order_id` and both states

#### Scenario: Ownership is not tied to guards

- **WHEN** `draft` declares `locks: [summary]` and no guard references `summary`
- **THEN** only `draft` may write `summary`, as for a guarded variable

### Requirement: A state's requires must be met before it is left

A state's `requires` SHALL list variable names that must be set before the state may be left.
The kernel SHALL block `archmax_advance` out of the state while any is unset (rule
`transition.requires`, evaluated before the edge), naming the unset variables, whoever calls it:
the agent, a grader or a code state's script. The block is recoverable — the caller sets them
and retries — and itself neither rejects the session nor routes `on_error`; an automated state
that then finishes without deciding fails as any undecided run does (see `automated-states`). A
seeded variable satisfies it without any action. The lint SHALL warn on a duplicated entry, and
SHALL NOT diagnose a required name nothing references. A
`${{…}}` guard reference that no seed, no `requires` (state or trigger) and not the built-in
`trigger` guarantees SHALL be a warning — at assembly, where the seeds are known, and in
`validate` without them — stating that the guard then rests on the agent having set it; an
`allow_always` reference adds that it binds in states reached before anything sets it.

#### Scenario: Exit blocked then permitted

- **WHEN** the active state declares `requires: [case_id]`, nothing set it, and the agent
  advances
- **THEN** the transition is refused naming `case_id`; once the agent sets it, the advance
  proceeds

#### Scenario: A code state's advance is held to requires

- **WHEN** a code state declares `requires: [case_id]` and its script calls
  `tools.archmax_advance({ to: "review", reason: "…" })` while `case_id` is unset
- **THEN** the call is refused naming `case_id` and nothing moves; once the script sets
  `case_id` and advances again, the transition is taken

#### Scenario: Unguaranteed guard reference

- **WHEN** a guard references `${{case_id}}` and neither a seed nor any `requires` names it
- **THEN** assembly and `validate` warn naming the reference and its entry, and the session
  still runs

### Requirement: archmax validate checks the document and what surrounds it

Static validation SHALL make no model calls: `validateWorkflow({ rootDir?, workflow?,
skills? })` and `archmax validate [workflow] [--root <dir>] [--json]` return diagnostics —
`severity` `error` or `warning`, a message, and where known a `file` and dotted `field` — with
`valid` false when any error is present. Beyond the schema and lint (reported in the loader's
words), validation SHALL check: the workflow slug shape; the runtime contract; every state
slug; each code state's `script` — that it resolves inside the workflow's `scripts/`, exists on
the authoring backend and imports only from `@archmax-ai/harness/*`; every skills list against
the registry; kernel probes of `tools.allow` and `tools.allow_always` entries the runtime would
refuse (a write into a runtime-owned or offload area, the read-only authored zone, a path or
tool a `forbid_always` or `forbid` list denies, an entry naming `task`, an `archmax_run` path
outside every skill bundle, a path that names the authoring backend, a path inside a bundle the
state does not enable), each an error; sibling workflows named by `archmax_workflow_<slug>`
entries (missing or unusable spec, no `manual` entry, a non-slug target, a cycle, a chain past
the dispatcher's depth bound — errors; a disabled target — warning); and each
`tests/*.test.yaml` case (schema errors, a `trigger` id no start state declares, a `from:`
fixture missing or escaping `tests/`). It SHALL read no grader definition outside the spec and
report no unloadable-grader advisory, because a grader state is declared whole in the document.
The CLI SHALL print diagnostics to stderr, the verdict line (or, with `--json`,
`{ workflow, valid, diagnostics }`) to stdout, and exit 0 when valid, 1 when not, 2 on a usage
error; with no workflow argument it SHALL validate the workspace's only workflow and refuse when
there are several or none.

#### Scenario: A leftover hook's script is not checked

- **WHEN** a state declares `before: { script: hooks/x.js }` and `workflows/<slug>/hooks/x.js`
  does not exist
- **THEN** `validate` reports the unrecognized-key error for `before` and nothing about the
  file: no hook referent is resolved or checked

#### Scenario: Missing code-state script

- **WHEN** a code state declares `script: scripts/x.js` and `workflows/<slug>/scripts/x.js` does
  not exist
- **THEN** `validate` reports an error naming the state and the resolved path

#### Scenario: A code-state script with a foreign import

- **WHEN** a code state's script imports from `node:fs`
- **THEN** `validate` reports an error naming the state, the script and the import

#### Scenario: No grader directory is consulted

- **WHEN** `validate` runs against any workspace
- **THEN** it reads no grader definition file and reports no diagnostic about one being absent,
  unparseable or skipped at runtime

#### Scenario: Inert run grant

- **WHEN** a state allows `{ tool: archmax_run, paths: ["scratchpad/**"] }`
- **THEN** `validate` reports an error that `archmax_run` is confined to skill bundles
  (`script.skill-only`), so the entry grants nothing

#### Scenario: Delegation chain checked across siblings

- **WHEN** `a` allows `archmax_workflow_b` and `b` allows `archmax_workflow_a`, or a target
  declares no `manual` entry
- **THEN** `validate` reports an error naming the chain, or the missing `manual` entry, from
  the same sibling-workflow walk

#### Scenario: Case trigger unknown

- **WHEN** a case declares `trigger: { id: does_not_exist }`
- **THEN** `validate` reports an error listing the triggers the workflow declares; a `deliver`
  step's trigger id is not cross-checked, since a park awaits no declared id

### Requirement: A typed return is checked where it is written

When an `archmax_set_variables` call — the agent's, a grader's or a code state's script's —
writes a variable that the current turn's trigger declares as a **typed** entry of its
`returns`, the runtime SHALL refuse the call — atomically, nothing written — if the value does
not conform to the declared type, naming the variable, its type, the trigger that declares it
and the kind of value that arrived. The refusal SHALL be a correctable tool refusal, not a
governance failure: the session continues and the caller may write a conforming value. A
variable no typed return of the current turn's trigger names SHALL be written as today, whatever
it holds.

#### Scenario: A mistyped return is refused at the write

- **WHEN** the session's trigger declares `returns: [{ name: approved, type: boolean }]` and the
  agent calls `archmax_set_variables({ variables: { approved: "yes" } })`
- **THEN** the call is refused naming `approved`, `boolean` and the trigger, nothing is written,
  and the session continues

#### Scenario: A conforming return is written

- **WHEN** the agent then calls `archmax_set_variables({ variables: { approved: true } })`
- **THEN** `approved` is set to `true`

#### Scenario: An undeclared variable is written freely

- **WHEN** the agent writes `scratch: { a: 1 }` and no typed return names `scratch`
- **THEN** the write succeeds

#### Scenario: A code state's mistyped return is refused the same way

- **WHEN** under the same trigger a code state's script calls
  `tools.archmax_set_variables({ variables: { approved: "yes" } })`
- **THEN** the call is refused naming `approved`, `boolean` and the trigger, and nothing is
  written

### Requirement: One mapping from a signature to JSON Schema

The runtime SHALL publish one pure mapping from a list of signature entries to a JSON Schema
object, and every schema the runtime itself produces from a signature — the delegation tool's
input schema — SHALL be built by it, so a host that builds an external schema from the same
signature (an MCP tool, a form, an API) describes exactly what the runtime enforces. The mapping
SHALL produce `{ type: "object", properties, required }`, with one property per entry in
declaration order: `string`, `integer`, `number`, `boolean`, `object` and `array` as the JSON
Schema `type` of the same name; `date` as `{ type: "string", format: "date" }`; `date-time` as
`{ type: "string", format: "date-time" }`; `file` as `{ type: "string", format: "file" }`; an
untyped entry as a schema with no `type`; and an entry's `description` as the property's
`description`. `required` SHALL name every entry of a `requires` list, since each is mandatory.
For a `returns` list it SHALL name every entry, since the completion check guarantees each is
set.

The runtime SHALL also publish the conformance rule as a pure function: given signature entries
and a value map, it returns one issue per missing name and per non-conforming value — the
variable, its declared type and the kind of value found — and nothing for a conforming map. The
turn boundary, the completion check, the write check and the delegation refusal SHALL all decide
by it.

#### Scenario: A typed signature becomes a schema

- **WHEN** the mapping is given `[{ name: order_id, type: string, description: "The order." },
  { name: due, type: date }, { name: note }]`
- **THEN** it yields `properties` `order_id: { type: string, description: "The order." }`,
  `due: { type: string, format: date }` and `note: {}`, with `required: [order_id, due, note]`

#### Scenario: A file entry becomes a string with format file

- **WHEN** the mapping is given `[{ name: invoice, type: file, description: "The invoice." }]`
- **THEN** it yields `invoice: { type: string, format: file, description: "The invoice." }`

#### Scenario: The conformance rule names every problem

- **WHEN** the rule is given `[{ name: quantity, type: integer }, { name: due, type: date }]`
  and `{ quantity: 2.5 }`
- **THEN** it returns an issue naming `quantity` as not an `integer` and one naming `due` as
  missing

#### Scenario: One rule decides everywhere

- **WHEN** a host validates a value map with the published rule and it reports no issue
- **THEN** a session seeded with that map is not refused at the turn boundary for its signature,
  unless a `file` value names no file the session may read

### Requirement: A file value names a file the session may read

Where a `file` value crosses a boundary, the runtime SHALL refuse it unless it names a file (not
a folder) in that session's workspace that the session may read on runtime authority: the zone
rules, the workflow's mount grants on workflow scope (a governed mount no grant of the workflow
names is out of reach), and every workflow-wide denial, its own and inherited ones. The refusal names the variable,
`file` and the cause. The boundaries are the turn boundary, `archmax_set_variables` for a typed
return, the completion check, and a delegation call.

#### Scenario: A host seed naming no file is refused

- **WHEN** a session starts on `requires: [{ name: invoice, type: file }]` seeded with
  `scratchpad/attachments/invoice.pdf` and the session holds no such file
- **THEN** no model call is made and the session is refused naming `invoice`, `file` and that
  nothing is at that path

#### Scenario: A return written before its file is refused at the write

- **WHEN** the current turn's trigger declares `returns: [{ name: report, type: file }]` and the
  agent calls `archmax_set_variables({ variables: { report: "scratchpad/report.pdf" } })`
  before writing that file
- **THEN** the call is refused as a correctable tool refusal naming `report` and `file`, nothing
  is written, and the same call succeeds once the file exists

#### Scenario: A return whose file is gone at completion

- **WHEN** `report` was set while the file existed, the agent removes the file, and the session
  finishes in a terminal state
- **THEN** the session is rejected naming the terminal state, `report` and `file`

#### Scenario: A folder is not a file

- **WHEN** a `file` value names `scratchpad/attachments`, which is a folder in the session
- **THEN** it is refused at whichever boundary it crosses

#### Scenario: An authored file is a file value

- **WHEN** a session starts on `requires: [{ name: template, type: file }]` seeded with
  `skills/billing/assets/template.pdf`, a file the workspace mounts
- **THEN** the session starts and `template` reads that path

#### Scenario: A denied path is refused

- **WHEN** the workflow declares `mounts: { forbid_always: [reference] }` and a `file` value names
  `reference/salaries.pdf`, or a value names `checkpoints/cp-1.json`
- **THEN** it is refused naming the variable, `file` and the rule that denies the read, at
  whichever boundary it crosses

#### Scenario: A path under a mount the workflow grants nowhere is refused

- **WHEN** the table governs `invoices` because another workflow in the tree grants it, the
  session's workflow grants it in no state, and a `file` value names `invoices/a.xml`
- **THEN** it is refused naming the variable, `file` and `mount.not-allowed`, at whichever boundary
  it crosses

### Requirement: A leftover before or after key fails loading

`before` and `after` SHALL NOT be state keys. A state that still declares either SHALL fail to
load with the standard unrecognized-key error naming the key and its dotted path
(`states.<slug>.after`), and `archmax validate` SHALL report the identical diagnostic. There
SHALL be no special-cased message and no migration shim: the key's value is not read, converted
or rewritten, whatever it holds.

#### Scenario: A leftover after key fails loading

- **WHEN** state `draft` declares `after: { script: hooks/check.js }`
- **THEN** loading fails with the unrecognized-key diagnostic naming `after` at
  `states.draft.after`, `createAgent` throws `WorkflowLoadError`, and `archmax validate` reports
  the identical diagnostic

#### Scenario: The value is never read

- **WHEN** a state declares `before: [{ rubric: { instructions: "Check the tone." } }]` or
  `before: { script: hooks/x.js, max_iterations: 2 }`
- **THEN** the diagnostic names only the unrecognized key and its path, says nothing about the
  value's shape, and suggests no replacement

#### Scenario: Every state type refuses the keys alike

- **WHEN** an `agent`, `human`, `grader` or `code` state declares `before:` or `after:`
- **THEN** loading fails with the same unrecognized-key diagnostic, because the keys exist on no
  state type

### Requirement: A code state declares its script

A `type: code` state SHALL declare `script`: a workflow-relative path inside `scripts/`, ending
in `.js` or `.mjs`, with no `..` segment, confined segment by segment (`scripts/check.js`
resolves to `workflows/<slug>/scripts/check.js`). A malformed path SHALL be a schema error at
`states.<slug>.script`. A code state without `script`, and a state of any other type that
declares one, SHALL each be a document-level (`refineSpec`) error, because the runtime cannot
run either.

#### Scenario: A code state names its script

- **WHEN** state `check-refund` declares `type: code` and `script: scripts/check-refund.js`
- **THEN** the spec loads and the script resolves to `workflows/<slug>/scripts/check-refund.js`
  on the authoring backend

#### Scenario: Confined script path

- **WHEN** a code state declares `script: skills/x/scripts/check.js`, `script: /abs/check.js`,
  `script: scripts/../escape.js`, `script: hooks/check.js` or `script: scripts/check.ts`
- **THEN** loading fails addressed to `states.<slug>.script`, naming the required location
  inside `scripts/` and the accepted extensions

#### Scenario: A code state without a script

- **WHEN** a state declares `type: code` and no `script`
- **THEN** loading fails naming the state and stating that a code state must declare `script`,
  and `archmax validate` reports the identical message

#### Scenario: A script on another state type

- **WHEN** an `agent` state (declared or by default), a `human` state or a `grader` state
  declares `script: scripts/check.js`
- **THEN** loading fails naming the state and stating that only a code state runs a script

### Requirement: A grader state declares instructions and at least one transition

A `type: grader` state SHALL declare non-empty `instructions`, which the grader judges by, and
at least one transition. Each SHALL be a **lint error**: the spec loads and the runtime
tolerates it, while `archmax validate` fails. A grader decides, as a person at a human state
does, and a grader with nowhere to send the session could only approve by finishing silently,
which would fail open.

#### Scenario: A grader without instructions

- **WHEN** a `type: grader` state declares no `instructions`, or whitespace-only ones
- **THEN** the spec loads, and `archmax validate` reports an error naming the state and stating
  that a grader needs instructions to judge by

#### Scenario: A grader with no transitions

- **WHEN** a `type: grader` state declares no `transitions`
- **THEN** the spec loads, and `archmax validate` reports an error naming the state and stating
  that a grader must declare at least one transition to decide between

#### Scenario: A well-formed grader validates clean

- **WHEN** grader state `review-enrichment` declares `instructions` and transitions to
  `enrichment-reported` and back to `enrich-order`
- **THEN** `archmax validate` reports no diagnostic about the state

### Requirement: Keys a state type never reads are lint errors

`archmax validate` SHALL report an **error** for a key the state's type never reads, while the
spec still loads and runs: on a `code` state, `instructions`, `model`, `budget`, `evidence` and
`approvers`; on a `grader` state, `evidence`, `approvers` and `budget.maxParks`. Each diagnostic
SHALL name the state, the key and the state's type.

#### Scenario: Instructions on a code state

- **WHEN** a `type: code` state declares `instructions:`
- **THEN** the spec loads, and `archmax validate` reports an error naming the state and
  `instructions`, because a code state makes no model call

#### Scenario: A model or a budget on a code state

- **WHEN** a `type: code` state declares `model: small-model` or `budget: { timeoutMs: 5000 }`
- **THEN** `archmax validate` reports an error naming the state and the key

#### Scenario: Evidence and approvers on an automated state

- **WHEN** a code or grader state declares `evidence: [scratchpad/answer.json]` or
  `approvers: [support-lead]`
- **THEN** `archmax validate` reports an error naming the state and the key: both belong to a
  human state's decision record

#### Scenario: A park budget on a grader

- **WHEN** a `type: grader` state declares `budget: { maxParks: 1 }`
- **THEN** `archmax validate` reports an error naming `budget.maxParks`, while
  `budget: { timeoutMs: 60000 }` on the same grader draws no diagnostic

### Requirement: An automated state's allow list names no tool it is never offered

In a `grader` or `code` state, a `tools.allow` entry naming a tool its type withholds
(`STATE_TYPE_TOOLS[type].withheld`: `write_todos`, `archmax_eval`, `archmax_run`, `archmax_wait`
and `archmax_reset`) SHALL be a **lint error** naming the state and the tool. No automated state
is offered those tools, so the entry grants nothing: the spec still loads, and the runtime leaves
the tool off the state's surface. A `tools.allow_always` entry naming
one of those tools SHALL draw no such error: it grants the tool in the workflow's agent and human
states, and every automated state is left without it.

#### Scenario: A workflow-wide sandbox grant skips the automated states

- **WHEN** the root declares `tools: { allow_always: [read_file, archmax_eval] }` and the workflow
  has a code state
- **THEN** `archmax validate` reports no error for the entry, the agent states are granted
  `archmax_eval`, and the code state's script is offered `read_file` and not `archmax_eval`

#### Scenario: A sandbox grant on a code state

- **WHEN** a `type: code` state declares
  `tools: { allow: [{ tool: archmax_run, paths: ["skills/x/scripts/**"] }] }`
- **THEN** the spec loads, `archmax validate` reports an error naming the state and
  `archmax_run`, and the state's script is not offered `archmax_run`

#### Scenario: A park tool on a grader

- **WHEN** a `type: grader` state declares `tools: { allow: [archmax_wait] }`
- **THEN** `archmax validate` reports an error naming the state and `archmax_wait`, because an
  automated state never parks

### Requirement: A signature entry may declare rules

An object entry SHALL accept, beside its `type`, the rules that type takes, spelled as JSON
Schema keywords: on `string` `format` (`email`, `url`, `phone`), `pattern`, `minLength`,
`maxLength`, `enum` and `content` (`text`, `markdown`, `html`); on `integer` and `number`
`minimum`/`maximum` as numbers; on `date` `minimum`/`maximum` as `YYYY-MM-DD` or `today`; on
`date-time` as an RFC 3339 date-time or `now`; on `array` `minItems`/`maxItems`; on `file`
`accept` and `maxSize`.

#### Scenario: Every rule on a type that takes it loads

- **WHEN** a signature declares `{ name: customer_email, type: string, format: email }`,
  `{ name: order_id, type: string, pattern: "^A-[0-9]+$", maxLength: 24 }`,
  `{ name: priority, type: string, enum: [low, normal, high] }`,
  `{ name: note, type: string, maxLength: 2000, content: markdown }`,
  `{ name: quantity, type: integer, minimum: 1, maximum: 100 }`,
  `{ name: due, type: date, minimum: today }`,
  `{ name: starts_at, type: date-time, maximum: "2027-01-01T00:00:00Z" }`,
  `{ name: tags, type: array, minItems: 1, maxItems: 10 }` and
  `{ name: invoice, type: file, accept: [.pdf], maxSize: 10MB }`
- **THEN** the spec loads with no diagnostic

#### Scenario: maxSize is read as bytes

- **WHEN** an entry declares `maxSize: 10MB`, `maxSize: 512KB` or `maxSize: 2048`
- **THEN** the normalized entry carries `maxSize` `10000000`, `512000` or `2048`

#### Scenario: Symbolic date bounds stay symbolic

- **WHEN** an entry declares `{ name: due, type: date, minimum: today }`
- **THEN** the normalized entry carries `minimum: today`, read against the clock only when a
  value is checked

### Requirement: A rule declaration that cannot hold is refused

Loading SHALL fail, naming the trigger, the entry and the key, and `archmax validate` SHALL report
the same, for: a rule on a type that does not take it or on an untyped entry; `format` together
with `pattern`; a `pattern` that does not compile, uses a lookaround or a backreference, or is
over 1,000 characters; a `min…` above its `max…`; an empty or repeated `enum` or `accept`; a
negative or fractional length or count; and a malformed bound, `format`, `content`, extension or
size.

#### Scenario: A rule on the wrong type

- **WHEN** an entry declares `{ name: quantity, type: integer, format: email }`
- **THEN** loading fails with a message naming `quantity`, `format` and that it applies to
  `string` entries only

#### Scenario: A rule on an untyped entry

- **WHEN** an entry declares `{ name: note, maxLength: 10 }`
- **THEN** loading fails naming `note`, `maxLength` and that the entry needs a `type`

#### Scenario: format and pattern together

- **WHEN** an entry declares `{ name: contact, type: string, format: email, pattern: "@acme\\." }`
- **THEN** loading fails naming `contact` and saying an entry declares `format` or `pattern`,
  not both

#### Scenario: A pattern that does not compile, or is not linear

- **WHEN** an entry declares `pattern` as `"[a-"`, `"(?=a)b"`, `"(?<!a)b"`, `"(a)\\1"` or a
  1,001-character string
- **THEN** loading fails naming the entry and `pattern`, quoting the engine's error for the first
  four and the 1,000-character limit for the last

#### Scenario: Inconsistent bounds

- **WHEN** an entry declares `minLength: 5, maxLength: 3`, `minimum: 10, maximum: 1`,
  `minimum: 2026-12-01, maximum: 2026-11-01`, `minItems: -1`, `enum: []` or `enum: [a, a]`
- **THEN** loading fails naming the entry and the offending key

#### Scenario: No platform policy in the SDK

- **WHEN** an entry declares `{ name: body, type: string, maxLength: 1000000 }`
- **THEN** the spec loads: the SDK caps no length

### Requirement: An authored pattern is matched in linear time

A `pattern` SHALL be matched by a linear-time regular-expression engine with RE2 semantics,
never by a backtracking engine, so a value's check takes time linear in its length whatever the
pattern. A pattern SHALL also compile as an ECMA-262 regular expression with the `u` flag
(compiled, never executed), so a JSON Schema validator reads the same pattern. A pattern
matches when it is found anywhere in the value; an author anchors with `^…$`.

#### Scenario: A catastrophic pattern stays fast

- **WHEN** an entry declares `pattern: "(a+)+$"` and a value of 8,000 `a`s followed by `!` is
  checked
- **THEN** the check reports the value as not matching within milliseconds

#### Scenario: RE2-only syntax is refused

- **WHEN** an entry declares `pattern: "(?i)abc"` or `pattern: "\\pL+"`
- **THEN** loading fails naming the entry and `pattern`, because a JSON Schema validator could not
  read it

#### Scenario: An unanchored pattern matches anywhere

- **WHEN** an entry declares `pattern: "[0-9]"` and the value is `"order 7"`
- **THEN** the value conforms

### Requirement: Rules are checked after the type, one issue per entry

The conformance rule SHALL check an entry's rules only on a value that conforms to its type, and
SHALL report at most one issue per entry: the first rule broken, in the order `format`/`pattern`,
`enum`, `minLength`/`maxLength`, `minimum`/`maximum`, `minItems`/`maxItems`, `accept`. The issue
SHALL be an `invalid` issue carrying the rule's name and a message naming the variable. Nothing
SHALL be coerced or trimmed.

#### Scenario: A mistyped value reports the type only

- **WHEN** an entry declares `{ name: quantity, type: integer, minimum: 1 }` and the value is the
  string `"0"`
- **THEN** one issue reports `quantity` as not an `integer`, with no rule

#### Scenario: The first broken rule is the one reported

- **WHEN** an entry declares `{ name: order_id, type: string, pattern: "^A-[0-9]+$",
  maxLength: 4 }` and the value is `"B-12345"`
- **THEN** exactly one issue is reported, for `pattern`: `'order_id' must match ^A-[0-9]+$`

#### Scenario: Whitespace is not trimmed

- **WHEN** an entry declares `format: email` and the value is `" a@b.co"`
- **THEN** the value does not conform

#### Scenario: An entry without rules checks as before

- **WHEN** an entry declares only `{ name: quantity, type: integer }`
- **THEN** every value is judged and worded exactly as it was before rules existed

### Requirement: Each rule's check

Each rule SHALL be decided as follows: `format: email` by the WHATWG valid-email-address grammar
with a domain of at least two labels; `format: url` as an absolute `http:`/`https:` URL with no
credentials and no whitespace or control character; `format: phone` as E.164; `enum` by exact,
case-sensitive membership; lengths in code points; numeric and date bounds inclusive; item counts
by array length; `accept` by the path's last extension, case-insensitively.

#### Scenario: Email addresses

- **WHEN** an entry declares `format: email`
- **THEN** `ann+orders@example.co` conforms, and `ann@localhost`, `"ann"@example.co`,
  `ann@example..co`, `ann@-example.co` and `annexample.co` do not, each reported as
  `'<name>' must be an email address`

#### Scenario: URLs

- **WHEN** an entry declares `format: url`
- **THEN** `https://example.com/a?b=1` conforms, and `ftp://example.com`, `javascript:alert(1)`,
  `/relative/path`, `https://user:pw@example.com` and `" https://example.com"` do not, each
  reported as `'<name>' must be an http(s) URL`

#### Scenario: Phone numbers

- **WHEN** an entry declares `format: phone`
- **THEN** `+4930123456` conforms, and `030123456`, `+0301234` and `+49 30 123456` do not, each
  reported as `'<name>' must be a phone number in international form, such as +4930123456`

#### Scenario: enum

- **WHEN** an entry declares `enum: [low, normal, high]` and the value is `"High"`
- **THEN** it is reported as `'<name>' must be one of low, normal, high`

#### Scenario: Lengths count code points

- **WHEN** an entry declares `maxLength: 2` and the value is two emoji, each outside the Basic
  Multilingual Plane
- **THEN** the value conforms, and a third emoji is reported as
  `'<name>' must be at most 2 characters`

#### Scenario: Numeric bounds are inclusive

- **WHEN** an entry declares `{ type: integer, minimum: 1, maximum: 100 }`
- **THEN** `1` and `100` conform, and `0` is reported as `'<name>' must be at least 1` and `101`
  as `'<name>' must be at most 100`

#### Scenario: Item counts

- **WHEN** an entry declares `{ type: array, minItems: 1, maxItems: 10 }` and the value is `[]`
- **THEN** it is reported as `'<name>' must hold at least 1 entry`

#### Scenario: accept

- **WHEN** an entry declares `{ type: file, accept: [.pdf] }`
- **THEN** `scratchpad/attachments/Invoice.PDF` conforms, and `scratchpad/attachments/invoice.png`
  is reported as `'<name>' must be a .pdf file`

#### Scenario: Linear in the value's length

- **WHEN** an email, a URL, a length or a pattern check is given a 1 MB string
- **THEN** it completes in time linear in the string's length

### Requirement: Date bounds read a clock the caller may pin

A `date` bound of `today` SHALL be the UTC calendar date of the check's clock, and a `date-time`
bound of `now` SHALL be the clock's instant. The clock SHALL default to the current time, and a
caller of the conformance rule MAY pin it. A literal bound SHALL be compared as a calendar date
(`date`) or an instant (`date-time`, offsets applied). Bounds are inclusive.

#### Scenario: today around a UTC midnight

- **WHEN** an entry declares `{ name: due, type: date, minimum: today }`, the clock is pinned to
  `2026-11-01T00:30:00+02:00`, and the value is `2026-10-31`
- **THEN** the value conforms, since the clock's UTC date is `2026-10-31`; `2026-10-30` is
  reported as `'due' must not be before today`

#### Scenario: A literal date bound

- **WHEN** an entry declares `{ name: due, type: date, minimum: 2026-11-01 }` and the value is
  `2026-10-31`
- **THEN** it is reported as `'due' must not be before 2026-11-01`

#### Scenario: now and offsets

- **WHEN** an entry declares `{ name: starts_at, type: date-time, minimum: now }`, the clock is
  pinned to `2026-11-01T10:00:00Z`, and the value is `2026-11-01T11:30:00+02:00`
- **THEN** it is reported as `'starts_at' must not be before now`, since the value is
  `09:30:00Z`

### Requirement: A file value is held to its maxSize where it crosses a boundary

Where a `file` value crosses a boundary (the turn boundary, `archmax_set_variables` for a typed
return, the completion check and a delegation call), the runtime SHALL refuse a value whose entry
declares `maxSize` when the file it names is larger, or its size cannot be determined, beside
the existence and permission refusals, naming the variable and the limit.

#### Scenario: An oversized file is refused at the start

- **WHEN** a session starts on `requires: [{ name: invoice, type: file, maxSize: 1KB }]` seeded
  with a path naming a 2,000-byte file the session may read
- **THEN** no model call is made and the session is refused with `'invoice' must be at most 1 KB`

#### Scenario: A file within its limit is accepted

- **WHEN** the same file is 1,000 bytes
- **THEN** the session starts

#### Scenario: One issue for the entry

- **WHEN** an entry declares `{ type: file, accept: [.pdf], maxSize: 1KB }` and the value names
  a missing `.png`
- **THEN** the only issue reported for the entry is that it must be a `.pdf` file

### Requirement: content is a declaration, not a check

`content` SHALL be carried by the normalized signature and mapped into the JSON Schema, and
SHALL NOT affect conformance: the runtime SHALL neither refuse nor alter a value for its
`content`. What a declared kind of text permits is a host's decision.

#### Scenario: HTML in a markdown entry is not refused

- **WHEN** an entry declares `{ name: note, type: string, content: markdown }` and the value is
  `"<script>alert(1)</script>"`
- **THEN** the value conforms and reaches the session unchanged

### Requirement: Rules map into the JSON Schema

The mapping from a signature to JSON Schema SHALL carry each rule JSON Schema can express:
`format: email` as `format: email`; `format: url` as `format: uri` with
`pattern: "^https?://"`; `format: phone` as the E.164 `pattern`; `pattern`, `minLength`,
`maxLength`, `enum`, numeric `minimum`/`maximum`, `minItems` and `maxItems` as themselves;
`content` as `contentMediaType` (`text/plain`, `text/markdown`, `text/html`). Date bounds,
`accept` and `maxSize` SHALL be left out.

#### Scenario: A ruled signature becomes a schema

- **WHEN** the mapping is given `[{ name: quantity, type: integer, minimum: 1, maximum: 100 },
  { name: website, type: string, format: url }, { name: due, type: date, minimum: today }]`
- **THEN** it yields `quantity: { type: integer, minimum: 1, maximum: 100 }`,
  `website: { type: string, format: uri, pattern: "^https?://" }` and
  `due: { type: string, format: date }`

#### Scenario: content becomes a media type

- **WHEN** the mapping is given `[{ name: note, type: string, content: markdown }]`
- **THEN** it yields `note: { type: string, contentMediaType: text/markdown }`

### Requirement: Rules hold wherever the signature holds

Every check that decides by the conformance rule SHALL enforce rules, with the rule's message:
the turn boundary over the trigger's `requires`, the completion check over its `returns`,
`archmax_set_variables` writing a typed return (a correctable tool refusal), a delegation's
arguments before the child runs, and a child's or a mock's returns when it settles.

#### Scenario: A firing breaking a rule does not start

- **WHEN** a session starts on `requires: [{ name: quantity, type: integer, maximum: 100 }]`
  seeded with `quantity: 101`
- **THEN** no model call is made and the session is refused naming the trigger and
  `'quantity' must be at most 100`

#### Scenario: A return breaking a rule is refused at the write

- **WHEN** the current turn's trigger declares `returns: [{ name: contact, type: string,
  format: email }]` and the agent writes `contact: "nobody"`
- **THEN** the call is refused naming the trigger and `'contact' must be an email address`,
  nothing is written, and the session continues

#### Scenario: A completion with a return breaking a rule is rejected

- **WHEN** a session finishes in a terminal state with `contact` holding a value that breaks
  its rule, set another way than `archmax_set_variables`
- **THEN** the session is rejected naming the state and the rule's message

#### Scenario: A delegation argument breaking a rule is refused

- **WHEN** a caller invokes `archmax_workflow_<slug>` whose `manual` trigger declares
  `requires: [{ name: priority, type: string, enum: [low, high] }]` with `priority: "urgent"`
- **THEN** the call is refused `invalid-param` before the child runs, naming
  `'priority' must be one of low, high`

#### Scenario: A child's return breaking a rule fails the call

- **WHEN** a child settles with a declared return that breaks its rule
- **THEN** the call fails `invalid-return` with the rule's message

### Requirement: The agent is told an entry's rules

Where the system prompt renders the current trigger's signature, an entry that declares rules
SHALL be rendered with them, after its type, as short phrases (`name (type; rule; rule) —
description`), so the agent is told what a value must look like before a write is refused for
it. An entry without rules SHALL render exactly as before.

#### Scenario: A ruled return is rendered with its rules

- **WHEN** the current trigger declares `returns: [{ name: contact, type: string, format: email,
  maxLength: 80, description: "The contact address." }]`
- **THEN** the prompt renders `- contact (string; an email address; at most 80 characters) — The
  contact address.`

#### Scenario: An entry without rules renders as before

- **WHEN** the current trigger declares `requires: [{ name: due, type: date }]`
- **THEN** the prompt renders `- due (date)`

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
