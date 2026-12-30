# Diagnostics

Load this when `archmax validate` or `archmax test` reports something its message alone does
not fix. Every diagnostic names the file and the field. Fix errors first, then every warning
you can.

## `archmax validate`

| The diagnostic says | Fix |
| --- | --- |
| `Unrecognized key: "<k>"` | A typo, or a removed key: [Removed keys](workflow-schema.md#removed-keys) says what to write instead. |
| `Unrecognized key: "authoring"` on a state | Move it to the root. A state that should not have the files denies the mount with `mounts.forbid`. |
| Human state must declare `approvers` | Name who decides. Ask the workflow's owner; never invent an address, and never turn the state into an agent state to be rid of the error. |
| Human state must declare `instructions` or a transition; a transition to itself; two transitions of one type | Add them; point the transition at the state that does the further work; map each labelled type to one target. |
| `transitions.<i>.description`: must be a non-empty string here: … | Say *when* to take the edge. Only an agent state's lone edge into another agent state goes without. |
| transitions to, or `on_error` routes to, an undefined state | Fix the slug, or add the state. |
| no start state, or several states declare one trigger | Exactly one state declares each trigger id under `triggers:`. |
| trigger declares an unknown key (warning) | The runtime reads `session`, `message`, `connection`, `description`, `requires` and `returns`, and keeps others for the host. |
| `script` missing, on another type, or outside `scripts/` | A code state has `script: scripts/<x>.js`: no `hooks/`, no `skills/…`, no `..`. |
| code state script not found, or imports from `<x>` | Create the file in the workflow's `scripts/`; import only from `@archmax-ai/harness/*`. |
| Code state declares `instructions` / `model` / `budget` / `evidence` / `approvers` | Drop it. Say what the script does in its JSDoc header and `summary`. |
| Grader state must declare `instructions` / at least one transition | Write its criteria, and give it a transition onward and one back to the state it grades. |
| Grader state declares `evidence` / `approvers` / `budget.maxParks` | Drop it. If a person is meant to decide, it is a human state. |
| `<type>` state is never offered `<tool>` | Drop the entry from the state's `tools.allow`. |
| `'*'` is not a tool name a grant may use | Move the wildcard into `forbid` or `forbid_always`. |
| allows `task` | Grade with a grader state, delegate with `archmax_workflow_<slug>`. |
| allows `archmax_run` on `skills/<x>/…`, which the state does not enable | Add `x` to the state's `skills.allow` or to `allow_always`, or drop the entry. |
| `'archmax_advance' cannot be denied outright` | Remove the entry, or guard it (`{ tool: archmax_advance, args: { to: [<state>] } }`). |
| not a skill slug (a path or a glob) | Use the bundle's directory name; narrow paths with a `tools.allow` entry. |
| guards on `${{x}}`, but nothing guarantees it (warning) | Add `x` to an earlier state's or the trigger's `requires`, or seed it. |
| an allow entry on a path in `scratchpad/` (warning) | Drop it, or govern a path outside it. |
| `tools.allow_always` grants none of the default tools (warning) | A declared list replaces them: list them, or remove the key. |
| a state both allows and forbids, forbids what nothing enables, repeats `allow_always`, or declares `allow: []` (warnings) | Drop the redundant entry. `forbid` is what subtracts. |
| a state has several transitions but no `instructions` (warning) | Say how the agent decides which one to take. |
| `Unsupported runtime contract 'archmax-harness@1'` (or `@2`) | Rewrite any hooks as states ([Removed keys](workflow-schema.md#removed-keys)), then set `version: "3"` or drop the block. |
| the agent cannot read `workflows/**` (an `instructions`, `evidence` or case `workspace` path) | Move the text into a skill bundle, or the path under `scratchpad/`. A workflow meant to work on those files says [`authoring`](workflow-schema.md#working-on-the-agents-own-workspace). |
| a `mounts` list names an authoring mount | Drop the entry, and give the workflow a root `authoring:`. |
| `authoring` without an authoring mount, or `read_write` on a read-only one (warnings) | The host has to serve the workspace as a mount declared `authoring: true`, writable for `read_write`. |

## A failed session

The CLI's state flow, on stderr, shows an automated state's run: `› code scripts/<x>.js` with
its `console.log` lines, `› grader grading`, and `✖ code failed <reason>` or
`✖ grader failed <reason>`. `--verbose`, or `onEvent` in a host, gives the events.

| The reason says | Fix |
| --- | --- |
| `<type> state '<s>' finished without calling archmax_advance or archmax_raise` | Every path of a script must advance or raise. A grader's `instructions` must say when to take each transition. |
| `exceeded its time budget (timeoutMs: N)` | Raise the state's `budget.timeoutMs`, or narrow what it must read. |
| `cannot advance from '<s>' to '<t>'`, or `cannot leave '<s>' yet: '<v>' …` | The target is not one of the state's transitions, or its `requires` are unmet. |
| `archmax_advance rejected: this state has decided` | A script or grader decided twice. Only the first counts. |
| a tool refused, or `tools.<x>` is `undefined`, in a code state | Grant it on the code state itself. |
| `mount.not-allowed` or `mount.read-only` on the agent's own files | The root `authoring:` key opens them, not a `mounts.allow` entry. |
| `recursion-limit` (`GraphRecursionError`) | States cycle within one turn, or an agent loops. Add a way out, or count rounds on the trail and give up. |
