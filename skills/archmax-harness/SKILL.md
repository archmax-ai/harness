---
name: archmax-harness
description: >-
  Build with the @archmax-ai/harness runtime for LangChain Deep Agents. Use this
  whenever you are designing, editing or fixing a workflow state machine (a
  workflow.yaml with states, transitions, human approvals, grader and code states,
  tool and skill governance, scripts, cases, or skill bundles), OR wiring the
  @archmax-ai/harness npm package into a backend service — assembling an agent with
  createAgent, sending turns, resuming human-in-the-loop states, or
  streaming the event stream / session artifacts so a frontend can visualize a
  session. Trigger this skill for phrases like "design a workflow", "author a
  workflow.yaml", "add a state/transition/check/approval", "archmax validate fails",
  "run an agent workflow from my worker", or "integrate @archmax-ai/harness" even when
  the runtime is not named explicitly.
---

# Building with @archmax-ai/harness

A workflow is one LangChain Deep Agent moved through the state machine its
`workflow.yaml` declares. Every spec targets runtime contract `3`
(`runtime: { engine: archmax-harness, version: "3" }`, or omit the block).

Load the one reference your task needs, and read a long one by section:

| You are about to… | Load |
| --- | --- |
| write or edit `workflow.yaml` | [`references/workflow-schema.md`](references/workflow-schema.md) |
| write a code state's script, a grader state, or an `archmax_run` script | [`references/code-states-and-scripts.md`](references/code-states-and-scripts.md) |
| write or fix a case (`tests/*.test.yaml`) | [`references/cases.md`](references/cases.md) |
| fix what `archmax validate` or `archmax test` reported | [`references/diagnostics.md`](references/diagnostics.md) |
| embed the harness in a service | [`references/backend-integration.md`](references/backend-integration.md) |

Do not read the SDK source, and do not list a workspace to learn its layout, which is
below. Two finished workspaces:
[`examples/refund/`](https://github.com/archmax-ai/harness/tree/main/examples/refund)
(minimal, run from code) and
[`examples/customer-support/`](https://github.com/archmax-ai/harness/tree/main/examples/customer-support)
(triggers, human states, a sub-workflow, skill bundles, cases).

## Decide who acts

Before you name a state, list the steps of the process and who does each. That decides
the state's type:

| Who does the step | State |
| --- | --- |
| The agent, with its tools | an agent state (the default) |
| A person | `type: human` |
| A rule a script can decide | `type: code` |
| A judgment of finished work (tone, completeness) | `type: grader` |

### A person's step is a human state

An approval, a choice, a review, a fact only a colleague knows, taking over a failed
case: each is a `type: human` state. The one exception is an answer from the person the
session is talking to. So ask: **does the person who must act read this session's
replies?**

- **Yes**, in a chat, or in a mail thread whose answers join the session through
  `session:`. The agent state asks and calls `archmax_wait` in the same message.
- **No**, for anyone else, and for everyone when a schedule, a webhook, a form, an event,
  an MCP call or another workflow started the session. Nobody reads those replies: a
  question there is lost, and the session completes as if it had been answered. Use a
  human state.
- **Both kinds of entry reach the step**: use a human state.

An agent state that does one of these hides a human state. Replace it:

- Its `instructions` say "ask … to approve", "get confirmation", "wait for the go-ahead",
  "escalate to …" or "a colleague will follow up".
- It sends a mail or a message that asks for a decision, then waits for the answer.
- One of its transitions is described as "The manager approved".

Write the human state so that the person can decide from it alone:

- `instructions` put the decision to the person, not to the agent.
- `approvers` (required) names who decides. Ask when you were not told, and never invent
  one: a host may let nobody else decide.
- `evidence` lists the files the decision rests on. The state before writes them.
- One transition per outcome, its `description` worded as the button. `refine` leads back
  to the state that redoes the work. The person's comment, or the fact you asked for,
  reaches the next state in the `[decision]` note.

Send there too what a person must rescue: the `on_error` of a state, and a check that has
given up. The agent announces the handoff by itself, so do not instruct it to.

### A check is a state

A code or grader state sits on the graph like any other, runs on entry without a call of
the agent's model, and leaves with `archmax_advance({ to, reason })`, whose `reason` the
next state reads, or with `archmax_raise`.

| You want | Shape |
| --- | --- |
| A check **in front of** the work | The trigger's entry is a code state that advances to the work, or to a state that declines it |
| A check **behind** the work | The state's transition points at a code or grader state with a transition onward and one **back**, whose `reason` names the fix |
| A bounded loop | The check counts its earlier send-backs on the trail, then advances to a human state or raises |
| Approve, then end | Approve into a terminal code state, which records the result with no further model call |
| Answer without a model | The entry is a code state that says the answer with `tools.archmax_add_message({ text })`, and advances to an agent state when it has none |

Check work the agent hands on (a report, a recorded decision), never a live answer: a
draft sent back is already part of the turn's reply. Tell the checked state that advancing
hands the work in, and to fix it when a note sends it back.

## Build a workflow

Design the whole file set, write each file once, then verify.

1. **Sketch the graph**: the states above as kebab-case slugs, the entry with
   `triggers: { manual: }` plus any host trigger, and a state without transitions for each
   way to end. Give each transition a `description` that says *when* to take it, never
   *where* it goes: it is all the agent learns about the edge. Only an agent state's
   single edge into another agent state goes without. Leave it out there, and never write
   "Proceed".
2. **Decide how the work fails.** Where a person can rescue it, route to a human state.
   Where nobody can, the agent ends the session with `archmax_raise({ code, reason })`:
   name the codes a host branches on in the `instructions` of the states that hit them.
3. **Sign an entry something calls** (a workflow, an MCP tool, a form): a `description`
   for the caller, and typed `requires` and `returns`.
4. **Write `workflow.yaml`** from the skeleton in the schema reference. Keep all twelve
   default tools under `tools.allow_always`, less the ones this workflow must not have. A
   state's behaviour goes in its own `instructions`, a rule for the whole session in the
   top-level `instructions`, and nothing about the machine itself in either.
5. **Write the scripts**, one per code state, JSDoc header first. Add a skill bundle only
   for data, an `archmax_run` script, or guidance several states share.
6. **Write the cases**: one per branch, one per path a check declines or sends back, one
   `decide:` per outcome of a human state, one `raised:` per failure a host branches on.
7. **Verify**: `archmax validate <slug>`, fix every error and every warning you can, then
   `archmax test <slug>`.

Two mistakes to avoid:

- **Describing another state.** The agent sees the active state and its transitions, never
  another state's `instructions`. A routing condition belongs in the edge's `description`.
- **Guessing shapes.** Before you name a field of a tool's result or a trigger's payload,
  get it from the host's describe or sample tools, or from a recorded session
  (`archmax sessions <id>`).

## Fix a workflow

1. `archmax validate <slug>`. Read only the files it names, edit once, validate again.
2. `archmax test <slug> [filter]`, and read the failing case's verdict line:
   - `reachedState`, `parked`, `raised`, `succeeded`, `trail`: routing or governance. Fix
     the routing state's `instructions`, the transition `description`s or the grants.
   - `reply`, `calledTool`, `grade`: the `instructions` of the state that answered.
   - A decline or a repeated send-back: a check is speaking. Fix what it names, or the
     check if it is wrong.
3. Change a case only when it asserts something the spec never promised. `grade` is the
   one non-deterministic assertion, so rerun it once before you call it a regression.

A session that completed although a person should have acted lacks a human state.

**Fix the rule, not the example.** A failing session or case shows one input of many. Name
the rule it breaks, change that rule for every input it governs, and never write the
example's names, wording or values into the workflow or a script. Then add a case with other
inputs under the same rule. If only the failing case turns green, or another turns red, the
change fits the example: take it back.

## Workspace layout

Nothing else is read.

```
<workspace>/
  AGENTS.md                      # optional persona, the first prompt layer
  workflows/<slug>/              # read by the runtime only; the agent cannot read it
    workflow.yaml                #   the machine (required)
    WORKFLOW.md                  #   optional Markdown appended to the prompt, no frontmatter
    scripts/<check>.js           #   code-state scripts, run by the runtime
    tests/<case>.test.yaml       #   one case per file; fixtures beside them
  skills/<slug>/                 # a skill bundle, mounted read-only, enabled by slug
    SKILL.md                     #   frontmatter (name = directory slug, description) and body
    scripts/<script>.js          #   archmax_run scripts, run by the agent
    assets/<file>                #   read-only data
  .env                           # ARCHMAX_* model configuration (never mounted)
  sessions/<id>/                 # one session; the agent's workspace root (never authored)
    scratchpad/                  #   the one zone every state may write
```

- Never point `instructions`, `evidence` or a case's `workspace:` at `workflows/**`. Text
  the agent needs goes in a skill bundle.
- Paths have no leading slash: `skills/order-data/assets/orders.json`,
  `scratchpad/refund.json`.
- Guidance for every workflow goes in `AGENTS.md`, for the session in the top-level
  `instructions`, for one state in its own. Never write one skill bundle per state.
- Every `.js` file opens with a JSDoc block: a title line, a blank line, then what it
  reads, what it checks or computes, and each outcome (for a code state, every advance
  target and why, and every raise). Admin UIs show it instead of the code.

## Commands

```bash
archmax validate [workflow] [--json]            # offline
archmax test [workflow] [filter] [--json]       # filter = case-id substring
archmax run <workflow> "<prompt>" [--session <id>] [--trigger <id>] [--variables '<json>'] [--file <var>=<path>]...
archmax sessions [session] [--json]             # list sessions, or one session's variables
archmax decide <session> --to <state> [--comment "…"]   # decide a human state
archmax reply <session> "<message>"             # message a session at a human state; it stays parked
archmax deliver <session> --trigger <id> [--variables '<json>']   # deliver to an archmax_wait park
```

`--root <dir>` sets the workspace and `--verbose` prints raw events. Exit codes: 0 done or
parked, 1 failure, 2 usage error. The CLI has no host tools, so a workflow that needs them
runs from code.

## Done when

- `archmax validate` is clean and `archmax test` passes.
- Every step a person takes is a human state, and someone told you its `approvers`.
- Every `.js` file opens with its JSDoc block.
- Wiring compiles against the installed package's exports.
