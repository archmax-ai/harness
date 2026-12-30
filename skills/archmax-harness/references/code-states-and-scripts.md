# Grader states, code states and scripts

Load this when you write a code state's script, a grader state, or a skill bundle's
`archmax_run` script. The keys each type takes are in
[`workflow-schema.md`](workflow-schema.md#state-keys), and its skeleton wires one of each.

## Pick the mechanism

| The work | Use |
| --- | --- |
| A deterministic check at a fixed point: a screen, a policy check, recording a result | a code state |
| A judgment of finished work: tone, completeness, faithfulness | a grader state |
| Deterministic work the agent decides to run: a calculation, a fan-out | an `archmax_run` script in a skill bundle |
| A process of its own, or one several workflows share | a sub-workflow |

The agent cannot call a grader or a code state. It reaches one only by a transition.

## How an automated state runs

A grader or code state runs whenever the session reaches it: an advance, a decision, an
`on_error` route, a turn that opens there, a reset. It takes the place of the agent's next
model call, so a chain of code states makes none. A chain that never reaches an agent state,
a human state or a completion ends at the turn's `recursionLimit`.

**Its tools** are its own state's: grant what a check reads or calls on the check itself, be
it a tool, a skill bundle or a mount. The controls it has, and the tools it is never offered,
are in the table under [Tool governance](workflow-schema.md#tool-governance).

**It decides** with `archmax_advance({ to, reason })`, checked at the call: the transition
must exist and the state's `requires` must hold. The first accepted advance or raise is the
decision, and takes effect when the state finishes cleanly.

| Outcome | When | Effect |
| --- | --- | --- |
| advanced | it advanced and finished cleanly | The session moves. The trail records `{ kind: code \| grader, to, reason }`, and the next state reads the reason as a `[code]` or `[grader]` note. A human target parks after its handoff message. |
| raised | it called `archmax_raise` | The session ends `failed` with that code and reason. |
| completed | a terminal state finished without either call | The session completes, held to the trigger's `returns`. |
| failed | it threw, timed out, or left a non-terminal state undecided | `on_error`, else the session ends rejected. A raise beats an error; an error discards an advance and every message the run added. |

**The history.** `archmax_get_history` answers `{ messages, trail }` as JSON: the session as
it stood on entry, oldest first, across every turn.

| Field | Shape |
| --- | --- |
| `messages` | `{ role, text, toolCalls?, tool?, id?, note? }`. `role` is `user`, `assistant`, `tool`, `system` or `runtime` (a runtime note, its kind in `note`). An `assistant` entry lists its calls in `toolCalls` as `{ id?, name, args }`; the `tool` entry with the same `id` carries the result in `text`. |
| `trail` | `{ to, kind, reason?, workflow?, status?, ts }`, where `kind` is `trigger`, `agent`, `human`, `grader`, `code`, `sub-workflow`, `reset` or `on_error`. Count earlier rounds here. |

Check the records (a tool's result in the history, a variable, a file), not the agent's
retelling of them, and never call a tool again to see its result: on an outside system that
is a second action. Where only the latest round counts, take the last match. An automated
state's own calls are not in the transcript.

## Code states

The script's default export is called once. It moves the session itself:

```js
/**
 * Refund decision check — the recorded decision must follow the refund policy.
 *
 * Looks the customer up with lookup_customer by the `email` variable. A refund is
 * due ("approved") only when the latest order is delivered, otherwise "denied".
 * Advances to review when `decision` matches. Otherwise back to decide, naming the
 * decision the policy requires, and to escalate once it was sent back twice.
 */
export default async function ({ variables, tools }) {
  const customer = JSON.parse(await tools.lookup_customer({ email: variables.email }));
  const order = customer?.order;
  const due = order?.status === "delivered" ? "approved" : "denied";
  if (variables.decision === due) {
    return tools.archmax_advance({ to: "review", reason: `The refund is ${due}, as the policy requires.` });
  }
  const { trail } = JSON.parse(await tools.archmax_get_history());
  const sentBack = trail.filter((step) => step.kind === "code" && step.to === "decide").length;
  await tools.archmax_advance({
    to: sentBack < 2 ? "decide" : "escalate",
    reason: `Order ${order?.id ?? "(none)"} is ${order?.status ?? "unknown"}, so the refund must be ${due}.`,
  });
}
```

| Input | Meaning |
| --- | --- |
| `state`, `trigger` | The code state's slug and the current trigger id. |
| `variables` | A read-only `name → value` map, the trigger's payload included. Write with `tools.archmax_set_variables`. |
| `tools` | The state's tools as async functions, by name (`tools.read_file`, `tools["archmax_workflow_enrich-order"]`) or camelCase. A tool the state does not offer is `undefined`. A refused call rejects with the reason. |

- **The return value is not read.** Every path through a non-terminal state's script must
  advance or raise.
- **Send work back; throw on infrastructure.** Parse what the agent wrote defensively and
  send it back with the fix as the `reason`. Let an unreadable database throw, so the state
  fails through `on_error`.
- **The sandbox** is a fresh QuickJS REPL per entry: top-level `await`, no Node APIs, bounded
  as a whole by `settings.timeoutMs`, awaited tool calls included. `console.log` lines become
  `code-output` events.
- **Imports** are limited to `@archmax-ai/harness/*` types, which are stripped:
  `import { defineCodeState } from "@archmax-ai/harness/sandbox"` types the input
  (`CodeStateInput`). Any other import fails the state.
- **No references.** `${{…}}` is plain text here: compose strings from `variables`.
- **A terminal code state** completes the session when its script returns. Set any declared
  `returns` first.
- **Saying something.** `tools.archmax_add_message({ text })` adds a message the session says
  to the person, part of the turn's `reply`. It lands when the run settles, unless the run
  fails; a raise keeps it. Use it to answer without a model call, or to tell the person why
  before `archmax_raise`.
- **Files.** `tools.read_file` answers a missing or binary file with an `Error: …` string
  instead of throwing, so check before you parse.

## Grader states

A grader is an isolated subagent whose criteria are the state's `instructions`. It sees the
session only through `archmax_get_history` and the work through its own state's tools.

- Say exactly when to take each transition. A grader that answers in text without deciding
  fails through `on_error`.
- It has no iteration budget. To give up after N rounds, have it count its send-backs on the
  trail (`kind` `grader`, `to` the graded state), then advance to a human state or raise.
- Name the part of the history that counts: "the last assistant message", "the files
  `enrichments` names".
- `budget.timeoutMs` bounds its whole run. Its `model` is resolved under the `grader` role.
- Its messages never enter the transcript and its tokens never stream: the session sees a
  trail step and a note.

## `archmax_run` scripts

`skills/<slug>/scripts/<x>.js` is a plain script with top-level `await` that the agent
decides to run.

| It gets | |
| --- | --- |
| `args` | The arguments the model passed, plus `args.variables`, a read-only snapshot. |
| `tools` | The calling state's tools, without the control tools. |
| its result | The value of its last expression, which the model reads as the tool result. |

1. **Get the shapes first**, from the host's describe tools and `archmax sessions <id>`.
2. **Write it**, JSDoc header first.
3. **Land the result in a variable.** A script cannot set one: return structured data, and
   name the variable in the calling state's `requires`, so that the agent records it.
4. **Announce it in the bundle's `SKILL.md`**: when to run it in the `description`; its path,
   its arguments and the variable for its result in the body.
5. **Grant it.** The calling state enables the bundle and allows every tool the script calls.

A script may fan out over a sub-workflow with `Promise.all`. Each call runs one child
session; `Promise.allSettled` keeps the ones that succeeded.

## The JSDoc header

[`SKILL.md`](../SKILL.md#workspace-layout) says what it holds. The description ends at the
first `@tag`. `archmax validate` does not check it, so keep the code true to it yourself.
