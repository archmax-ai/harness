## MODIFIED Requirements

### Requirement: The graph is disclosed only from the active state

The graph SHALL be disclosed the way the tool surface is: only from where the agent stands. On
every model call of the session's agent the runtime SHALL disclose the active state's **outgoing
transitions and nothing else of the graph** — one line per edge carrying the target's slug, its
declared `type` when not `none`, and its `description` (see the `workflow-spec` capability).
Beyond the target's slug and the markers below, the description SHALL be the only thing the agent
is told about an edge. A state's lone **undescribed** edge, which the schema admits only as an
agent state's single edge into another agent state, SHALL be introduced instead as the only way
out of the state, with no condition of its own: to be taken with `archmax_advance` as soon as the
state's instructions are done, without asking anyone whether to move on. Its line SHALL carry the
target's slug and markers and nothing else. No other state's `title`, `summary`,
`instructions`, `model`, `script`, `triggers`, `budget`, `requires` or transitions SHALL reach any
model call of the session's agent, no state the active state has no edge to SHALL be named, and
neither SHALL a count of the states. So a state the agent cannot advance to is a state it cannot
name, and a grader's criteria never reach the work it judges. What a grader's own model calls are
told is specified by the `automated-states` capability.

An edge's line SHALL mark a target that is a **human decision node**, a **grader** state, a
**code** state or a **terminal** state, because each changes what the call itself must carry or
what follows it — evidence may be attached only when advancing to a human state, a grader or code
state runs on its own and may send the session straight back with a note saying what to change, and
a human or terminal target means the agent stops rather than continues. Nothing further about the
target SHALL be rendered: the marker discloses the consequence of taking the edge, not the state on
the other side of it.

The active state's own markers SHALL be disclosed in the same block: that it is terminal. The
trigger signature SHALL be disclosed for the **run's own trigger only** — the `requires` it was
started with and the `returns` it must set before it completes — never for the triggers of states
this run did not enter.

A reply-only turn SHALL be disclosed no transitions at all, because it cannot move the session.

A workflow that declares `settings.wholeGraph: true` SHALL additionally disclose the workflow map
in the cacheable prefix (see the `runtime` requirement "The workflow map is rendered on request"):
every state's slug, markers and `summary`, its edges and its `on_error` route. In such a workflow
the agent may name any state, and the sentences above hold for every key the map does not render:
no state's `title`, `instructions`, `model`, `script`, `budget` or `requires`, no grader's or code
state's edge descriptions, and no trigger other than the run's own SHALL reach any model call of
the session's agent. Disclosure grants no movement: `archmax_advance` SHALL still accept only an
edge out of the active state, so a state named in the map is not a state the agent can move to
from anywhere else.

#### Scenario: Only the active state's edges are disclosed

- **WHEN** a workflow without `settings.wholeGraph` declares states `triage`, `refund-review`,
  `escalate` and `closed`, and the session is in `triage` with one transition to `refund-review`
- **THEN** the model call names `refund-review` and its description, and the prompt contains
  neither `escalate` nor `closed` anywhere

#### Scenario: A description is what the agent routes on

- **WHEN** the active state declares `- to: refund-review, description: "Refunds over $50."`
- **THEN** the disclosed line carries that description verbatim, and carries nothing of
  `refund-review`'s own `title`, `summary` or `instructions`

#### Scenario: A lone undescribed edge is taken once the state's work is done

- **WHEN** the active state `draft` declares `instructions` and its single transition
  `- to: send` with no description, and `send` is an agent state with a `title` and `instructions`
- **THEN** the disclosed block says the edge has no condition of its own and is to be taken as soon
  as the state's instructions are done, without asking anyone whether to move on, the edge's line
  is ``- to `send` `` with its markers, and nothing of `send`'s `title` or `instructions` appears

#### Scenario: A human target is marked, and only that

- **WHEN** a transition's target is a `type: human` state with `instructions`,
  `approvers` and three transitions of its own
- **THEN** the edge is marked as leading to a human decision node, and none of that state's
  `instructions`, `approvers` or transitions appear in the prompt

#### Scenario: An automated target's declaration is not disclosed

- **WHEN** a transition's target is a grader state with `instructions` and a `model`, and another
  transition's target is a code state with a `script`
- **THEN** each edge's line carries the target's slug, the marker `grader` or `code`, and the edge's
  description, and no model call of the session's agent carries the grader's `instructions` or
  `model`, or the code state's `script` path

#### Scenario: A terminal target is marked

- **WHEN** a transition's target declares no transitions of its own
- **THEN** the edge is marked terminal, so the agent finishes the work before advancing rather
  than advancing and expecting another turn

#### Scenario: The active state's terminality is stated, not inferred

- **WHEN** the active state declares no transitions
- **THEN** the block states that the state is terminal and no transition leads out of it, rather
  than leaving the agent to infer it from an absent list, and `archmax_advance` is not disclosed

#### Scenario: Only the run's own trigger signature is disclosed

- **WHEN** a workflow declares triggers `manual` and `inbound-email` on two different states and
  the session was started by `manual`
- **THEN** the block carries `manual`'s `requires` and `returns` and never mentions
  `inbound-email` or the state it enters

#### Scenario: A parked session is disclosed no edges

- **WHEN** a session parked at a human state is handed a reply and spends its reply-only model call
- **THEN** no transition is disclosed, because a reply-only turn cannot move the session

#### Scenario: The map names a state the agent cannot move to

- **WHEN** a workflow declares `settings: { wholeGraph: true }`, the session is in `triage` with one
  transition to `refund-review`, and the agent calls `archmax_advance({ to: "closed" })`, a state
  the map lists
- **THEN** the call is refused as an edge `triage` does not have, and the session stays in `triage`
