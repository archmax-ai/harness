## MODIFIED Requirements

### Requirement: The graph section is rendered from the spec

The graph section SHALL be a pure, deterministic function of the spec, in two halves. The
cacheable half is a `# Workflow: <title>` heading and the spec's `instructions` verbatim under
`## Instructions` when declared, then, only when the spec declares `settings.wholeGraph: true`, the
workflow map (see "The workflow map is rendered on request"); without the map it names no state.
The volatile half is rendered per model call for the active state only: the signature of the
trigger the session was started by, then that state's transitions — each as the target's
backticked slug, its markers (the edge `type`, `human decision node`, `grader`, `code`,
`terminal`) and its `description` — or, for a terminal state, the statement that no transition
leads out of it. Outside the workflow map, no other state's slug, `title`, `summary`,
`instructions`, budget or transitions SHALL be rendered, and transition lines SHALL name slugs,
never titles.

A grader state's `instructions`, the standard it grades against, SHALL reach no prompt of the
session's agent: the graph section renders no state's `instructions`, and an automated state makes
no model call of that agent, so the agent whose work is graded reads no part of the standard. No
prompt section SHALL render any `metadata` block, at the root or on a state.

#### Scenario: Only the active state's edges are rendered

- **WHEN** the session is in `identify-case`, whose transitions lead to `orders-question` and
  `refund-request`, `refund-request` declares `title: Evaluate refund request`, and the spec does
  not declare `settings.wholeGraph`
- **THEN** the graph section lists `` `orders-question` `` and `` `refund-request` `` with their
  descriptions, and contains neither `refund-request`'s title nor any state `identify-case` has no
  edge to

#### Scenario: A graded state says only that it is graded

- **WHEN** the agent state `enrich-order` has a transition to the grader state
  `review-enrichment`, whose `instructions` hold the enrichments' criteria
- **THEN** the prompt rendered in `enrich-order` discloses the grading only as that transition
  line, `review-enrichment` by slug with the transition's `description`, and contains no part of
  `review-enrichment`'s `instructions`, `model` or `budget`, whether or not the workflow map is on

#### Scenario: Metadata is never rendered

- **WHEN** a spec carries `metadata` at the root and on states
- **THEN** no part of either block appears anywhere in the rendered prompt

#### Scenario: Signature rendered under its entry state

- **WHEN** trigger `enrich` declares `requires: [order_id]` and `returns: [delayed]` and enters `enrich`
- **THEN** the `enrich` section says a run started by `enrich` arrives with `order_id` and must set
  `delayed` with `archmax_set_variables` before it completes

## ADDED Requirements

### Requirement: The workflow map is rendered on request

When the spec declares `settings.wholeGraph: true`, the cacheable half of the graph section SHALL
carry a workflow map after the workflow's instructions. The map SHALL say that it is for planning
and that the agent moves only along the transitions listed under "Current state". It SHALL list
every state once, in the spec's declaration order, each as its backticked slug, followed by:

- its own markers: `human decision node`, `grader` or `code` for its type, `entry` when a trigger
  enters it, and `terminal` when it declares no transitions;
- its `summary` verbatim, when declared;
- one line per outgoing transition. Out of an agent or a human state, a transition line SHALL be
  the line the "Current state" block renders for it: the target's slug, its markers and its
  `description`. Out of a grader or a code state, a transition line SHALL carry the target's slug
  and markers and no `description`, because those descriptions state the grading standard;
- one line naming its `on_error` target, when declared.

The map SHALL render no state's `title`, `instructions`, `model`, `script`, `budget`, `requires`,
`locks`, `approvers`, `evidence` or `metadata`, and no trigger id or signature. It SHALL be a pure
function of the spec, so the cacheable prefix stays byte-identical across a session's model calls,
reply-only turns included. A sub-workflow child SHALL render the map by its own workflow's setting.

#### Scenario: The map lists every state

- **WHEN** a spec declares `settings: { wholeGraph: true }` and states `triage`, `refund-review`
  (a human state), `escalate` and `closed`, and the session is in `triage`, which has one edge to
  `refund-review`
- **THEN** the cacheable prefix names all four states in declaration order with their markers,
  and the "Current state" block still lists only `triage`'s edge to `refund-review`

#### Scenario: A grader's edges carry no descriptions

- **WHEN** the map is on and grader state `review-enrichment` declares transitions to
  `enrich-order` with description "Some order lacks a carrier" and to `done` with description
  "Every order has a carrier and an ETA"
- **THEN** the map lists `` `enrich-order` `` and `` `done` `` (with its `terminal` marker) under
  `review-enrichment`, and neither description nor any part of the grader's `instructions` appears
  in any prompt of the session's agent

#### Scenario: An on_error route is shown

- **WHEN** the map is on and state `lookup` declares `on_error: escalate`
- **THEN** the map's entry for `lookup` carries a line naming `escalate` as its error route

#### Scenario: The map is stable across states

- **WHEN** the map is on and a session makes model calls in two different states
- **THEN** the cacheable prefix of both calls is byte-identical

#### Scenario: Without the setting the prompt is unchanged

- **WHEN** a spec omits `settings.wholeGraph` or declares it `false`
- **THEN** every rendered prompt is byte-identical to the prompt rendered before the setting
  existed
