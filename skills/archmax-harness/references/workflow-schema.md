# `workflow.yaml` reference

Load this when you write or edit a `workflow.yaml`. Scripts and grader criteria are in
[`code-states-and-scripts.md`](code-states-and-scripts.md), cases in [`cases.md`](cases.md).

The schema is strict: an unknown key is a load error that names it. Only `metadata` is
free, and a trigger declaration keeps a host's own keys with a warning.

Sections: The skeleton · Root keys · State keys · Human states · Transitions · Triggers and
signatures · Variables · Tool governance · Skill governance · Mount governance · Working on
the agent's own workspace · Moving, parking and failing · Budgets and `on_error` ·
Sub-workflows · Models · Removed keys · Paths and zones

## The skeleton

A workflow with every key, which validates clean. Start from it and delete what you do not
need.

```yaml
title: Refund desk                 # a label; the directory name is the workflow's slug
instructions: |-                   # rules for the whole session (a warning when absent)
  Decide only from records you have read; never guess an order.

  Write every file under scratchpad/.
runtime: { engine: archmax-harness, version: "3" }
disabled: false                    # true: no new turns start; parked sessions still finish
settings:
  model: gpt-5-mini                # the model every state runs on; overrides ARCHMAX_MODEL
  timeoutMs: 15000                 # per sandbox evaluation: one archmax_run call, one code-state script
  memoryLimitBytes: 67108864
  maxPtcCalls: 200                 # tools.* calls per evaluation
  maxResultChars: 20000            # characters of an evaluation's result
  wholeGraph: false                # true: show the agent a map of every state
tests:                             # the case suite
  maxConcurrency: 1                # only 1 is accepted
  caseTimeoutMs: 120000
  judge: {}                        # required by grade: ({} = the env model, or { model, modelOptions })
metadata: { canvas: { zoom: 1 } }  # host data the runtime never reads; keep it as you find it

tools:
  allow_always:                    # granted in every state. Declared, it REPLACES the twelve
    - ls                           #   default tools, so list them all and drop only what this
    - read_file                    #   workflow must not have. Host tools every state needs go
    - write_file                   #   here too.
    - edit_file
    - glob
    - grep
    - copy_file
    - move_file
    - remove_file
    - write_todos
    - archmax_eval
    - archmax_run
  forbid_always: []                # denied in every state; "*" = every tool but archmax_advance
skills:
  allow_always: [order-data]       # skill bundles enabled in every state, by slug
  forbid_always: []

states:
  decide:                          # the key is the state's slug
    title: Decide the refund       # a label for people; no model reads it
    summary: Record the decision and draft the email.   # a label for editors
    triggers:
      manual:                      # the entry the CLI, a host and a calling workflow use
        description: Decide one refund request.   # for callers; this session never sees it
        requires:                  # what a start must supply
          - email                  #   a bare name takes any value
          - { name: order_id, type: string, description: The order to refund. }
          - { name: contact, type: string, format: email }   # a rule beside the type
        returns: [decision]        # what the session guarantees when it completes
      email_reply:                 # a host trigger; its payload arrives as locked variables
        session: conversation_id   #   the session it joins, a dotted path over the variables
        message: false             #   for the host: where the message is, or false for none
        connection: mail           #   for the host: an access connection
    instructions: >-
      Look the customer up with lookup_customer. Record the decision with
      archmax_set_variables as `decision` (approved or denied), draft the email
      in scratchpad/email.md, then advance to check-decision. If a note sends
      you back, fix what it names and advance again.
    tools:
      allow:                       # adds to allow_always; naming a granted tool narrows it here
        - lookup_customer
        - { tool: write_file, paths: ["reports/${{order_id}}/*.md"] }
        - { tool: archmax_run, paths: ["skills/refund-policy/scripts/**"] }
        - archmax_workflow_enrich-order   # calls workflows/enrich-order/ as a sub-workflow
      forbid:                      # denied while this state is active; beats every grant
        - { tool: read_file, paths: ["skills/order-data/assets/archive/**"] }
    skills:
      allow: [refund-policy]       # adds to skills.allow_always
    requires: [decision]           # must be set before the session may leave this state
    locks: [decision]              # only this state may write it
    model: gpt-5                   # beats settings.model; or { id, connection?, reasoningEffort? }
    budget: { timeoutMs: 60000, maxParks: 3 }   # per model call; archmax_wait parks
    on_error: escalate             # where a failure of this state routes
    transitions:                   # none: a terminal state
      - to: check-decision
        description: The decision is recorded and the email is drafted.   # say WHEN

  check-decision:                  # a code state: runs its script, no model call
    type: code
    script: scripts/check-decision.js    # workflows/<slug>/scripts/check-decision.js
    tools: { allow: [lookup_customer] }  # what the script calls is granted HERE
    on_error: escalate
    transitions:
      - { to: review, description: The decision matches the refund policy. }
      - { to: decide, description: The decision contradicts the refund policy. }
      - { to: escalate, description: It still contradicts the policy after two send-backs. }

  review:                          # a human state: a person picks the transition
    type: human
    approvers: [finance@example.com]  # required: who decides
    instructions: Confirm the decision before the email goes out.   # required: the decision
    evidence: [scratchpad/email.md]   # always shown to the person
    transitions:                   # one per outcome; never to itself
      - { to: review-email, type: approve, description: Approve the decision. }
      - { to: decide, type: refine, description: Send it back with a comment. }

  review-email:                    # a grader state: an isolated subagent decides
    type: grader
    instructions: |-               # required: its criteria
      Read scratchpad/email.md and the `decision` variable.
      - Polite, states the decision plainly and names the order: advance to `send`.
      - Otherwise advance back to `decide`, saying exactly what to change. If the
        trail already holds two steps with kind "grader" and to "decide", advance
        to `escalate` instead.
    model: gpt-5
    budget: { timeoutMs: 60000 }   # bounds its whole run
    on_error: escalate
    transitions:
      - { to: send, description: The email is ready to send. }
      - { to: decide, description: The email needs changes. }
      - { to: escalate, description: The email still fails after two send-backs. }

  send:                            # terminal: no transitions
    tools: { allow: [send_email] }
    instructions: Send scratchpad/email.md to `email` with send_email.

  escalate:                        # what the workflow cannot finish, a person takes over
    type: human
    approvers: [support-lead@example.com]
    instructions: The refund could not be finished; the last note says why. Decide how it goes on.
    transitions:
      - { to: decide, type: refine, description: Try again with my comment. }
      - { to: close, type: approve, description: I take it over. }

  close:
    instructions: Tell the customer that a colleague is handling the refund and will reply.
```

The slug of a workflow (its directory) and of a state (its key) is kebab-case. `WORKFLOW.md`
beside the spec is optional prose for the prompt: only what the spec cannot say, and never
frontmatter, which is a load error. The runtime renders the graph from the spec itself.

## Root keys

| Key | What it does |
| --- | --- |
| `title` | A label for people. |
| `instructions` | Rules for the whole session, in the cached prompt prefix. Write a literal block (`\|-`): a folded one joins paragraphs. |
| `runtime` | `{ engine: archmax-harness, version: "3" }`, the only contract and the default. |
| `disabled` | `true` refuses new turns, follow-up messages and calls from other workflows. `decide`, `reply` and `deliver` still work. `archmax test` skips the suite and exits 0. |
| `settings.model` | A model id, or `{ id, connection?, reasoningEffort? }`: `connection` names a model connection of the host's environment, `reasoningEffort` what the model is asked for. Never an endpoint, a key or a temperature. It overrides `ARCHMAX_MODEL`, and a state's `model` replaces it whole. |
| `settings.timeoutMs` | Bounds one sandbox evaluation, a code state's whole script included (default 15000). |
| `settings.wholeGraph` | `true` shows the agent [the workflow map](#transitions). |
| `tests` | The case suite's settings. |
| `tools`, `skills`, `mounts` | Each `allow_always` and `forbid_always`: see governance below. |
| `authoring` | `read` or `read_write`: [the agent's own workspace](#working-on-the-agents-own-workspace). |
| `metadata` | Host data, such as an editor's canvas. Never read. Keep it verbatim when you rewrite a spec. |
| `states` | At least one state, and at least one with a trigger. |

## State keys

`to`, `on_error`, `archmax_advance` and `reachedState` resolve the state's slug, so rename a
state together with every reference to it.

| Key | On | What it does |
| --- | --- | --- |
| `type` | — | `agent` (the default), `human`, `grader` or `code`. |
| `title`, `summary` | all | Labels. No model reads them, except `summary` in the workflow map. |
| `triggers` | all | Makes the state an entry. |
| `instructions` | agent, human, grader | What the agent does here, the decision a person takes, or a grader's criteria. |
| `script` | code | `scripts/<file>.js` or `.mjs` in the workflow's directory, no `..`. |
| `tools`, `skills`, `mounts` | all | This state's `allow` and `forbid`. A grader or a script is held to its own state's lists. |
| `requires` | all | Variables that must be set before the session may leave. |
| `locks` | agent, grader, code | Variables only this state may write. One owner per variable, never `trigger` or `title`. |
| `model` | agent, human, grader | This state's model id. Naming the workflow's own is a warning. |
| `budget` | agent, grader | `timeoutMs`, and on an agent state `maxParks`. |
| `on_error` | all | The state a failure here routes to. |
| `transitions` | all | `[{ to, description?, type? }]`. None: the state is terminal. |
| `approvers`, `evidence` | human | Who decides, and the files always shown to them. |
| `metadata` | all | Host data, never read. |

What each type needs and refuses, as validate errors:

| Type | Requires | Refuses |
| --- | --- | --- |
| `human` | `instructions`, `approvers`, a transition | a transition to itself, two transitions of one labelled `type` |
| `grader` | `instructions`, a transition | `evidence`, `approvers`, `budget.maxParks` |
| `code` | `script` | `instructions`, `model`, `budget`, `evidence`, `approvers` |

## Human states

Which steps are human states is decided in [`SKILL.md`](../SKILL.md#a-persons-step-is-a-human-state).

- Entering one, from any state or `on_error` route, parks the session with a decision
  record: the state's `title`, its `evidence` plus the paths the advancing agent attached
  with `archmax_advance({ evidence })`, and its transitions.
- The runtime never checks who decided against `approvers`. A host may.
- The person picks a transition and may comment. The target reads both as a `[decision]`
  runtime note.
- `type` labels the choice: `approve`, `reject`, `refine` or `none`. Each labelled type maps
  to one target.
- Entering spends one reply-only model call, so the park carries a handoff message. Do not
  tell the agent to announce the handoff, or it says it twice.
- While parked, a message is answered without tools and the session stays parked. "Approve
  it" typed in the chat decides nothing.

## Transitions

The agent is shown the active state and one line per transition out of it:

```
- to `check-decision` (code) — The decision is recorded and the email is drafted.
- to `review` (human decision node) — The decision needs a person's approval.
- to `close` (terminal) — The order does not exist.
```

Nothing else of the target is disclosed, so a routing condition kept in the target's
`instructions` or `summary` is never read. The `description` says **when** to take the edge
(`The refund is over $50, or the customer has asked twice.`), never **where** it goes.

**A lone edge between agent states** needs no `description` when the state has
`instructions`: the agent takes it once they are done. When moving on waits for something
they do not say, such as the customer's reply, describe the edge. An approval is not such a
condition: it is a human state. Every other edge must be described: one of several, one out
of or into a human, grader or code state, one back into its own state, and one out of a
state without `instructions`.

**The workflow map** (`settings.wholeGraph: true`) adds every state to the cached prefix,
with its type, `summary`, edges and `on_error` route. Turn it on when the agent has to plan
several states ahead, and write each `summary` as one line for the agent. Keep a grader's
criteria out of its `summary`. The map adds no moves.

A session is in one state at a time. Sequence what would be branches; concurrency belongs
to sub-workflow calls.

## Triggers and signatures

A trigger is declared only under the `triggers:` of the state it enters, keyed by its id,
and each id belongs to one state. Several ids on one state make it the entry for each:
branch on the variable `trigger`.

- **`manual`** is the entry the CLI, a host's plain turn and a calling workflow use. **Any
  other id** is a host trigger, whose payload arrives as locked variables.
- **`session:`** names the session the trigger joins, as a bare path (`conversation_id`,
  `triggers.-1.conversationId`; `-1` is the last element), not `${{…}}`. When it is absent
  or does not resolve, the trigger starts a session of its own.
- **Every declared trigger starts a session.** Declare no trigger for an event that must
  only reach a live session: the host delivers it by session id.

**The signature**, `requires` and `returns`, is enforced. An entry is a bare name, which
takes any value, or `{ name, type?, description?, …rules }`. Type an entry when something
outside the session builds or reads the value.

- `type` is `string`, `integer`, `number`, `boolean`, `date` (`YYYY-MM-DD`), `date-time`
  (RFC 3339 with an offset), `object`, `array` or `file`. Nothing is coerced, and a typed
  entry never takes `null`.
- **Rules** narrow a typed entry:

  | On | Rules |
  | --- | --- |
  | `string` | `format` (`email`, `url`, `phone` in E.164), or `pattern` (RE2, unanchored, no lookaround or backreference); `minLength`, `maxLength`; `enum`; `content` (`text`, `markdown`, `html`: for the host, never checked) |
  | `integer`, `number`, `date`, `date-time` | `minimum`, `maximum`, inclusive; `today` and `now` for the dates |
  | `array` | `minItems`, `maxItems` |
  | `file` | `accept` (extensions like `.pdf`), `maxSize` (bytes, `<n>KB`, `<n>MB`) |

- A start that omits a `requires` name or mistypes one is refused before any model call.
- `returns` is checked when the session completes, not while it is parked. An unset return
  rejects a top-level session. A child completes, and its caller gets `null` and a `note`,
  which is why `note` may not be declared. A mistyped return is rejected in both. Lock a
  return only once it is final.
- A `file` value is a workspace path. Tell the agent to write the file before it sets the
  variable, which is refused otherwise.
- The trigger's `description` is for callers. An entry's is shown to the agent.

## Variables

One flat, undeclared store per session, `name → value`:

- **The host seeds** a variable, always **locked**.
- **The agent sets** one with `archmax_set_variables`; `lock: true` freezes it until
  `archmax_reset`. A misspelled name creates a new variable, which only a `requires`
  surfaces.
- **A state owns** one with `locks: [name]`. Pair it with `requires`, and give the states
  that use the value a transition back to its owner.

Two names are reserved: `trigger`, the current trigger id, always locked, and `title`, the
session's one-line label, which the agent sets.

**References.** `${{name}}` or `${{a.b.-1.c}}` resolves in two places:

- **In a `tools.allow` glob**, as a guard:
  `{ tool: gmail__send, args: { to: ["${{from_email}}"] } }`. Lock what a guard reads and
  name it in an earlier `requires`: a guard that cannot resolve fails the session.
- **In any text argument the model writes.** Tell a state that must emit a stored value to
  write the reference (`Quote the message by writing ${{inbound.text}}`): it is exact and
  costs no tokens.

A path must end at a scalar, and a value is matched literally. A reference that is the whole
argument keeps its type (`{ quantity: "${{count}}" }` passes a number). `$${{name}}` writes
the characters. Scripts get no references: they read `variables`, or `args.variables` in an
`archmax_run` script.

## Tool governance

Closed by default. **Grants add up; a denial beats every grant, and no narrower level widens
a denial.** `tools`, `skills` and `mounts` share one shape: `allow_always` and
`forbid_always` at the root, `allow` and `forbid` on a state.

- **`tools.allow_always`** is granted in every state. Absent, it is the twelve default tools
  the skeleton lists. Declared, an empty list included, it is exactly what it lists.
- **A state's `tools.allow`** adds to that. Naming a tool the workflow already grants
  **narrows** it in that state. A host tool or a sub-workflow always needs an entry.
- **`tools.forbid_always`** denies in every state and in every sub-workflow the session
  calls. **A state's `tools.forbid`** denies while it is active.

Each type always has its controls, and is never offered what it withholds, whatever grants
it:

| State type | Controls | Withheld |
| --- | --- | --- |
| `agent`, `human` | `archmax_advance`, `archmax_reset`, `archmax_wait`, `archmax_raise`, `archmax_get_variables`, `archmax_set_variables` | — |
| `code` | `archmax_advance`, `archmax_raise`, `archmax_get_variables`, `archmax_set_variables`, `archmax_get_history`, `archmax_add_message` | `write_todos`, `archmax_eval`, `archmax_run`, `archmax_wait`, `archmax_reset` |
| `grader` | as `code`, without `archmax_add_message` | as `code`, and `archmax_add_message` |

`archmax_advance` is absent in a terminal state. A withheld tool in `allow_always` is left
out of these states; in their own `tools.allow` it is a validate error. Deep Agents' `task`
can be granted nowhere: grade with a grader state, delegate with a sub-workflow.

**Entries.**

```yaml
- read_file                                                     # any arguments
- { tool: write_file, args: { file_path: ["reports/*.json"] } } # matches when any glob matches
- { tool: copy_file, paths: ["skills/**", "reports/**"] }       # every path argument must match
- { tool: "*", paths: ["secrets/**"] }                          # forbid lists only
```

- In a forbid entry one matching path denies; in an allow entry every path must match.
- `*` never crosses `/`, `**` does, and both match dot-files. `""` matches only an empty
  value.
- Paths are canonicalized before they are matched. Any other argument is matched as written.
- An entry may carry `connection`. For a tool the host declares to take one, it is part of
  the match: list the tool once per connection, each entry with its own guards.
- `copy_file` and `move_file` take `{ source, destination, overwrite? }`. A call naming
  several paths is refused when any one is.
- `scratchpad/` is open to every file tool the state is granted, so an entry on a path in it
  narrows nothing. To govern where a result lands, allow a path outside it, such as
  `reports/*.json`.

## Skill governance

A skill bundle is granted by slug. Enabling one makes `skills/<slug>/**` readable and its
scripts runnable, with no `tools.allow` entry. A bundle a state does not enable is
undisclosed.

```yaml
skills:
  allow_always: [order-data]            # every state has it; name it on no state
states:
  refund:
    skills: { allow: [refund-policy] }  # adds one, and has both
  route:
    skills: { forbid: [order-data] }    # opts out
```

- `allow: []` on a state denies nothing (a warning): `forbid` subtracts. At the root,
  `allow_always: []` says that every bundle is state-specific.
- `archmax_run` runs only the scripts of an enabled bundle. Confine it with
  `{ tool: archmax_run, paths: ["skills/<slug>/scripts/**"] }`.
- A grader or code state enables what it reads itself. Enable a bundle there alone when the
  agent must not see it.

## Mount governance

A mount is a folder or a file the host routes into the workspace, such as `reference/`.
Naming one in a spec does not create it.

- An **ungoverned** mount, the default, is visible in every state unless a `forbid` takes it
  away. A **governed** one is reachable only where a `mounts` list grants it.
- An entry is the mount's name (`reference`, `catalogs/eu`, never a glob), which reads, or
  `{ mount: <name>, access: read | read_write }`. Writing needs the host to serve it
  writable, one grant that says `read_write`, and no applying grant that says `read`.

## Working on the agent's own workspace

`workflows/**` is closed to every agent, and `AGENTS.md` and `skills/` are read-only. A
workflow that reviews or improves its agent says so at the root, for every state:

```yaml
authoring: read_write        # or `read`
states:
  improve:
    triggers: { manual: }
    transitions:
      - { to: report, description: The change is written. }
  report:
    mounts: { forbid: [agent] }   # a state that should not have the files
```

- The files sit under the host's **authoring mount**, whose name the "Current state" block
  gives (`<mount>/workflows/<slug>/workflow.yaml`), never at `workflows/`. No `mounts` list
  opens it; `forbid` and `forbid_always` take it away.
- A `paths` entry narrows only the tool it names. To hold a state to one workflow's files,
  scope or forbid each of the five tools that write.
- A child answers to its own workflow's key. Whether a write lands in a draft or in the live
  files is the host's decision.

## Moving, parking and failing

- **Advance.** `archmax_advance({ to, reason, evidence? })` is the agent's only move, one per
  message. A refused one leaves it in the state to try again.
- **Wait.** `archmax_wait({ reason, until? })` parks an agent state for an event or a time,
  in the same message as the question it asks. `until` (`30m`, `2h`, `1d` or an ISO instant)
  is a `resumeAt` for the host's scheduler. A delivered trigger continues the **same
  state**, its payload as locked variables. Bound a polling loop with `budget.maxParks`. A
  decision by someone outside the conversation is a human state, never a wait.
- **Raise.** `archmax_raise({ code, reason })`, alone in its message, ends the session
  `failed` at once, with no `on_error` route and no `returns` check. It is for failure only:
  a session that never raises succeeds, whatever its reply says. A child that raises fails
  its caller's call.
- **Reset.** `archmax_reset({ reason })` returns to the entry state and releases the agent's
  locks. Forbid it when a session must never restart.
- **The next turn** of a finished session starts in the state it ended in, or at the entry
  when that was an automated state. Give a state transitions onward when a conversation must
  move on from it.

## Budgets and `on_error`

- `budget.timeoutMs` bounds each model call of an agent state and a grader's whole run.
  `budget.maxParks` bounds an agent state's `archmax_wait` parks.
- Nothing in the spec counts model calls. LangGraph's `recursionLimit` bounds a turn: 400
  graph steps unless the host sets one, every model call, tool batch and automated state
  being a step. Hitting it ends the session `failed` (`recursion-limit`), with no `on_error`
  route.
- **`on_error` takes** an exceeded budget, a failed sub-workflow call nothing recovered, and
  a grader or code state that threw, timed out or finished undecided. The target reads the
  reason as an `[error]` note. Without an `on_error`, the session ends rejected.
- Point `on_error` at a state that acts on the failure: normally a human state. An agent
  state that only reports it ends the session as a success.
- A refused call or advance, and a tool that throws, leave the agent in place.

## Sub-workflows

A state calls another workflow of the workspace by allowing `archmax_workflow_<slug>`:

```yaml
enrich:
  instructions: >-
    Call archmax_workflow_enrich-order with the order id, then record what it
    returns as `enrichment` with archmax_set_variables.
  requires: [enrichment]                # nothing records the result for you
  tools:
    allow: [archmax_workflow_enrich-order]
  transitions:
    - to: reply
```

- **The child's `manual` trigger is the signature**: `requires` are the parameters, `returns`
  the result, `description` the tool's description. The call answers
  `{ message, returns: { … } }`, or the closing message alone.
- **The child is a separate session** with its own transcript and `scratchpad/`. It receives
  only its arguments, locked. Type a file entry `file`, so that it is copied across.
- **Fan out** with parallel calls, or `Promise.all` in a script. Depth is bounded at 3 and
  concurrency at 4.
- **A failed call** routes the calling state through `on_error` when the agent finishes,
  unless a later successful call of the same workflow recovers it. A refused call ran
  nothing: correct it and retry.
- **A child's human state parks the caller too.** Call such a child from an agent state: in
  a script, it fails.
- **`forbid_always` binds every child.** A child inherits no per-state list.

## Models

A state's `model` beats `settings.model`, which beats `ARCHMAX_MODEL`. Name one only where
the work differs in kind: a small model for classification and extraction, the default for
drafting, judgment and states with many tools or transitions. A model instance the host
passes to `createAgent` outranks every declared id.

The top-level `instructions` are sent on every call, and a state's only while it is active.
Every call also states the current date and time in UTC.

## Removed keys

Each is a load error.

| Key | Write instead |
| --- | --- |
| root `name:` / `description:` | `title:` / `instructions:` |
| root `policy:` | `tools.forbid_always` and `skills.forbid_always` |
| root `skills.allow` | `skills.allow_always` plus the state lists |
| root `budget`, state `budget.maxTurns` | Nothing: the `recursionLimit` bounds a turn |
| state `before:` / `after:`, `max_iterations`, `max_corrections`, root `extensions:` | A `before` check is a code state in front of the state, an `after` check a code state behind it, a rubric a grader state behind it. Count send-backs on the trail. Move scripts from `hooks/` to `scripts/`, and decide with `tools.archmax_advance` or `tools.archmax_raise`. |
| state `type: wait`, transition `on:` | `archmax_wait` in the state that needs the answer |
| state `type: trigger`, root `triggers:` | `triggers:` on the state it enters |
| state `type: workflow`, `workflow:`, `params:`, `for_each:`, `result:` | An agent state allowing `archmax_workflow_<slug>`, with `requires` |
| state `parallel:` / `join:` | Sequenced states |
| state `authoring:` | `authoring:` at the root |
| `runtime.version` `1` or `2` | `"3"`, or no `runtime` block |
| `WORKFLOW.md` with frontmatter | `workflow.yaml` plus a plain `WORKFLOW.md` |
| `tests.config.js` | The `tests:` block |

## Paths and zones

- The agent's root is the session. `scratchpad/` is writable in every state that has a file
  tool. `large_tool_results/` and `conversation_history/` are read-only to the agent;
  `checkpoints/` and `artifacts/` are the runtime's.
- Mounts are read-only unless the host serves them writable.
- Write paths without a leading slash, and never author a `run/` prefix.
