---
title: Glossary
description: One term per concept, covering the vocabulary used in code, workflow.yaml, the prompt, the CLI, and these docs.
sidebar:
  order: 4
---

The archmax harness uses one name for each concept, everywhere it appears. That means
identifiers, `workflow.yaml` keys, the text the model reads, CLI output, and
these pages. A page or an error message that uses a different word for one of
the concepts below is a defect. Please report it.

## The software

| Term | Meaning | Not called |
| --- | --- | --- |
| **archmax harness** (the SDK) | This package: `createAgent`, the CLI, the testing engine. "The harness" is its short form once the full name has appeared. | framework, platform, engine |
| **runtime** | What executes a session: the governed Deep Agent, its middleware, the kernel, the sandbox. Also the `runtime:` block in `workflow.yaml`, which names the contract version the workspace was written against. | harness |
| **kernel** | The pure, synchronous function that turns a proposed action (a tool call or a transition) into a verdict: allow or block, with the rule and its reason. Shared by the runtime and by `archmax validate`. | policy engine |
| **Deep Agents** | The LangChain library the archmax harness is built on. The archmax harness reaches for its mechanisms wherever they exist. | the framework |

## Authoring

| Term | Meaning | Not called |
| --- | --- | --- |
| **workspace** | The directory (or backend) a workflow is authored in: `AGENTS.md`, `workflows/`, `skills/`. | project, root |
| **workflow** | One authored unit under `workflows/<slug>/`: a `workflow.yaml` and an optional `WORKFLOW.md`. The slug is its identity. | process, flow |
| **spec** | The parsed `workflow.yaml` document, as the schema defines it. | machine spec, definition |
| **machine** | The compiled object built from a spec that the runtime consults for transitions, tool surfaces and enabled skills. It is internal to the runtime and appears in the SDK as `WorkflowMachine`. | graph |
| **state** | A key under `states`. The unit a session moves between. Its `type` says who runs it: the session's agent (`agent`, the default), a person (a **human state**), or the runtime (an **automated state**). A state with no transitions is **terminal**. | node, step, phase |
| **human state** | A state with `type: human`. The session parks there and a person picks the transition. Its `approvers` say who. | review node, approval step |
| **automated state** | A grader state or a code state: a state the runtime runs on entry, in place of the agent's next model call, that leaves by `archmax_advance` or ends the session with `archmax_raise`. It cannot park. | hook, gate, guard |
| **grader state** | A state with `type: grader`. It runs a **grader**, an isolated subagent whose criteria are the state's `instructions`. The grader reads the session's history and decides where the session goes: onward, back with what to change, or `archmax_raise`. | grading rubric, judge, hook |
| **code state** | A state with `type: code`. It runs the JavaScript file its `script` names (`workflows/<slug>/scripts/<file>.js`) in the sandbox. The script moves the session with `tools.archmax_advance` or ends it with `tools.archmax_raise`. | hook, gate, guard, script hook |
| **slug** | The kebab-case identity of a workflow or a state, and the token every route resolves against. | id, key, name |
| **title** | A human label beside a slug, for display; routing goes by the slug. Also the reserved variable `title`, which names a session's task for a listing. | name, label |
| **transition** | A declared edge from one state to another, taken by `archmax_advance`. A transition carries a `description`, the only thing the agent is told about it; at a human state it is also the decision's button label. Only an agent state's single edge into another agent state may go without one, and is then taken once the state's instructions are done. It may carry a `type` (approve, reject, refine, none). | edge, route |
| **rule** | A constraint a signature entry declares on its value beyond its type: a format, a pattern, a length, a range, a set of values (`format`, `pattern`, `maxLength`, `minimum`, `enum`, …). Checked wherever the type is. | validator, constraint, check |
| **trigger** | How a session starts or resumes: `manual` (a prompt), or a host-declared id. Declared under the `triggers:` of the state it enters, keyed by id. That state is its entry, and the declaration carries its session path and signature. | event, firing |
| **default tools** | The built-ins a workflow that does not declare `tools.allow_always` is granted in every state: the file tools, the file operations, `write_todos` and the sandbox tools. A declared `tools.allow_always` replaces them, so a workflow that declares it lists the ones it wants. An automated state is never offered `write_todos` or the sandbox tools. | essential tools, standard tools |
| **always-on tools** | Tools permitted in every state: the workflow-wide grant (what `tools.allow_always` lists, or the default tools when it is absent), the state type's control tools, and any tool the host passes as `essentialTools`, less what the type withholds: an automated state is never offered `write_todos`, the sandbox tools, `archmax_wait` or `archmax_reset`, and a grader state never `archmax_add_message`. Every other tool is granted per state under `tools.allow`. | essential tools |
| **skill bundle** | A capability under `skills/<slug>/`: a `SKILL.md`, optional `assets/`, optional `scripts/`. A list names its slug to enable it: `skills.allow_always` at the workflow root (every state), or a state's own `skills.allow` (that state). The two lists add. | skill (alone), capability |
| **authoring skill** | The Agent Skill shipped with the SDK that teaches a coding agent how to author a workspace. It shares the file format of a skill bundle; its reader is the coding agent doing the authoring. | the harness skill |
| **sub-workflow** | Another workflow in the same workspace, called as a tool named `archmax_workflow_<slug>`. It runs as a **child session**. | delegation node, nested workflow |
| **case** | One declarative test document under `workflows/<slug>/tests/*.test.yaml`, run by `archmax test`. | offline test, eval, scenario |
| **grade** | A case assertion that asks a model, the **judge** (`tests.judge`), to score a turn against a threshold. It runs host-side after the turn and is not a grader state. | grader |

## Running

| Term | Meaning | Not called |
| --- | --- | --- |
| **session** | The durable conversation a workflow runs in, and the folder that holds it under `sessions/<id>/`. | run, thread, conversation |
| **turn** | One invocation on a session: a prompt, a decision, a reply, or a delivery. | segment, step |
| **session store** | Where sessions physically live: the filesystem by default, any Deep Agents backend, or memory. | run store |
| **mount** | A route in the agent's workspace composite: a key at the root served by a backend, read-only by default. Where the host declares it `governed`, each state reaches it through `mounts.allow` / `mounts.forbid`, read or read/write per the grant's `access`. | zone (for a mount), plane |
| **authoring mount** | A mount the host declares `authoring: true`: the workspace the agent is authored in, served for the workflows that work on it. A workflow reaches it through its `authoring` key, read or read/write, and through no `mounts` list. | agent mount, config mount |
| **zone** | The kernel's classification of a path: a mount, the working area, an offload area, a runtime-internal area, or the authoring backend. | area |
| **authoring backend** | The backend the runtime reads specs (grader states' criteria included), code-state scripts and cases from. The runtime alone reads it; assembly fails if a workspace exposes it. An authoring mount is the governed way to let a workflow work on those files. | authoring plane, governance plane |
| **scratchpad** | `scratchpad/`, the one working area a session can always write to. | output, work |
| **control tools** | The runtime tools a state type always has, whatever its `tools` governance. An agent or human state: `archmax_advance`, `archmax_reset`, `archmax_wait`, `archmax_raise`, `archmax_get_variables`, `archmax_set_variables`. A grader state: `archmax_advance`, `archmax_raise`, `archmax_get_variables`, `archmax_set_variables`, `archmax_get_history`. A code state: the grader state's and `archmax_add_message`. Exported per type as `STATE_TYPE_TOOLS`. | workflow tools |
| **sandbox tools** | `archmax_eval` (inline code) and `archmax_run` (an authored script), both executing in the QuickJS sandbox. | interpreter tools |
| **delegation tools** | `archmax_workflow_<slug>`, one per sub-workflow a state allows. | task tools |
| **file tools** | Deep Agents' `ls`, `read_file`, `write_file`, `edit_file`, `glob`, `grep`. | filesystem middleware |
| **variables** | The session's flat key-value store, readable by the model and guards as `${{name}}`, and by scripts as a plain map. A **locked** variable, one the host seeded or the agent locked, is one `archmax_set_variables` refuses to change. | session variables, context |
| **park** | A session suspended and waiting: for a **decision** at a human state, or for **input** after `archmax_wait`. | interrupt, suspension, wait state |
| **raise** | Ending a session as a failure with `archmax_raise({ code, reason })`, because the work cannot be completed or accepted. The agent, a grader or a code state's script may raise. The session is **failed** and its outcome carries the code and reason as `exit`. A **rejected** session was ended by governance or the runtime instead; a **completed** one is a success. | exit, abort, error |
| **decide · reply · deliver** | The three ways a parked session resumes: a person picks a transition; a person sends a message the model answers on a reply-only turn; the host delivers a trigger with variables. | respond, resume, send |
| **pending delivery** | A delivery a host holds for a session whose turn is under way, numbered by the host. A running turn takes it before a model call and applies it as a delivery into a park is applied, each number once. | queued message, injected message |
| **runtime note** | A transcript message the runtime itself wrote: an arrival, a decision, an error route, a sub-workflow result, or an automated state's move or raise (kinds `grader` and `code`). | narration, system message |
| **trail** | The checkpointed audit trail of a session: every transition (the agent's, a person's, a grader's, a code state's), reset and delegation. | trajectory |
| **history** | What `archmax_get_history` returns to a grader or a code state's script: the session's whole transcript and trail as `{ messages, trail }`, each tool message carrying its call's result inline. A code state adds to it with `archmax_add_message`: an assistant message, the session speaking. | transcript (for the whole), context |
| **state flow** | The CLI's rendering of the event stream while a session runs. | trail (for the rendering) |
| **artifacts** | Files the runtime writes about a session on request: `graph.json`, `trail.json`, `variables.json`, `metadata.json`. | outputs |
| **events** | The typed stream (`onEvent`) every diagnostic flows through. | logs |
