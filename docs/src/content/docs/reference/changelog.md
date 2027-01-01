---
title: Changelog
description: One section per release, newest first, saying what changed and where the current behaviour is documented.
sidebar:
  order: 6
---

Newest first. Each section says what changed and links to the guide that describes the behaviour
as it is today; the guides themselves describe only the present. Every release also has
[GitHub release notes](https://github.com/archmax-ai/harness/releases) listing its pull requests.

## 2.13.0

A workflow can name the connection its model is called through.

- **`model` takes a mapping.** `settings.model` and a state's `model` accept
  `{ id, connection?, reasoningEffort? }` beside the id string. `connection` names a model
  connection of the host's environment, so one workflow can run on another provider's model. See
  [`model`](/reference/machine-spec/#model).
- **`modelFactory` receives it** as a fourth argument, `declared`. Existing factories keep working.
  Without a factory the id and the effort run on the configured endpoint, and assembly warns about
  the connection.
- **`pricing` may be a function** of the declared model, and a `model-usage` event carries the
  declared `connection`. See [`pricing`](/reference/public-api/#pricing-cost).
- `WorkflowMachine.modelFor()` returns the declaration as `{ id, connection?, reasoningEffort? }`
  instead of the id, and `declaredModels()` lists the positions that declare one.
- **The authoring skill** tells authors to fix the rule a failure shows and never the single example,
  and its skeleton no longer denies `archmax_reset`.

## 2.12.0

A human state says who decides.

- **Breaking for `archmax validate`: `approvers` is required on a human state.** A `type: human`
  state whose `approvers` is missing, empty or blank is an error. Name the people who decide, such as
  `approvers: [finance@example.com]`. The spec still loads and runs, so deployed workflows and parked
  sessions carry on. `validateSpec` on `@archmax-ai/harness/spec` reports the same error. See
  [human-in-the-loop states](/guides/workflow-machine/#human-in-the-loop-states).
- **The authoring skill puts a person's steps on the graph.** It says which steps are human states
  and which belong in the conversation, and it is about a quarter shorter. The skeleton and the
  reference workspace now escalate to a human state instead of an agent state that promises one.

## 2.11.0

`authoring` is the workflow's key.

- **Breaking: the key moves to the spec root.** `authoring: read` or `authoring: read_write` beside
  `mounts` opens the agent's own files to the whole workflow. On a state it is an unknown key and
  a load error: move it to the root, and where a state should not have the files, deny the mount
  there with `mounts: { forbid: [<mount>] }`. See
  [`authoring`](/reference/machine-spec/#authoring-working-on-the-agents-own-workspace).
- **Runtime authority follows it.** A `file` value names a path in an authoring mount wherever the
  workflow's key reads it, decided for the workflow as it is for a granted mount.
- `WorkflowMachine.authoringAccess()` takes no state. `workflowGrantedMounts` and
  `workflowMountWritable` answer for authoring mounts too.

## 2.10.0

A state can work on the workspace its agent is authored in.

- **`authoring` on a state.** `authoring: read` lets a state read the agent's `AGENTS.md`,
  workflows and skill bundles, and `authoring: read_write` lets it change them. A state without
  the key reaches none of them, and a state's own key is the whole of its access: `read` never
  writes, whatever another state says. See
  [`authoring`](/reference/machine-spec/#authoring-working-on-the-agents-own-workspace).
- **`authoring: true` on a mount.** A host serves those files under a key of its choosing by
  marking the mount. Only a state's `authoring` key opens it, never a `mounts` list, and the
  backend decides whether a write lands in a draft or in the live files. `validate` reports a key
  with no such mount to open and a `mounts` grant that names one. See
  [letting a workflow work on the workspace](/guides/authoring-plane/#letting-a-workflow-work-on-the-workspace).
- **Evidence is held to the attaching state's mounts.** `archmax_advance` refuses an `evidence`
  path under a mount the state does not have, a governed mount it was not granted and a denied
  one included, so an approver is shown nothing the state was kept from. See
  [evidence](/guides/workflow-machine/#evidence-declared-plus-whatever-the-session-attached).
- **A state's own `mounts.forbid` hides the mount from its listings** on a table that governs no
  mount, as it already did on one that governs some.
- `MountPrefixes` carries the names as `authoring`. `WorkflowMachine.enabledMounts`,
  `workflowAlwaysMounts` and `workflowGrantedMounts` take the table's prefixes; a bare list of
  governed names still works. New on the machine: `authoringAccess(state)` and
  `mountReachable(state, name, prefixes)`.

## 2.9.0

Claude behind an OpenAI-compatible endpoint is cached again, with nothing to configure.

- **The harness marks Claude's calls over chat completions.** For a `ChatOpenAI` serving a
  Claude model id (behind LiteLLM, OpenRouter or another gateway) with `ARCHMAX_API_MODE=chat`,
  every model call carries Anthropic's `cache_control` on the static system block, on its last
  message and on the message that opened the turn, at a 5-minute lifetime. User and tool
  messages are sent as content blocks. A request a host's middleware already marked keeps its
  own markers. On the Responses API LangChain drops the markers, so nothing is marked there and
  the endpoint caches Claude as before (behind LiteLLM, `enable_anthropic_prompt_caching`).
  `ChatAnthropic` and `ChatBedrockConverse` stay with Deep Agents' own caching. There is still no
  setting: no `promptCache`, `settings.prompt_cache` or `ARCHMAX_PROMPT_CACHE*`. See
  [prompt caching](/guides/token-efficiency/#prompt-caching).

## 2.8.0

The agent can see the whole workflow, if the workflow asks for it.

- **`settings.wholeGraph`.** `true` puts a workflow map into the cached prefix, after the
  workflow's instructions. The map lists every state with its markers, its `summary`, its edges
  and its `on_error` route, so the agent can plan its route. Edges out of a grader or a code state
  show their targets only, and no state's `title` or `instructions` is rendered. `archmax_advance`
  still takes only an edge out of the active state. The default is unchanged: without the setting,
  the agent sees only the active state's edges. See
  [the workflow map](/guides/workflow-machine/#the-workflow-map).
- The platform prompt no longer says there is no map. It says the edges under "Current state"
  are the only moves.

## 2.7.0

The model calls the Responses API, LangChain keeps its reasoning, and the endpoint does the
caching. Upgrading from 2.6 is [three steps](#migrating-from-26).

### Breaking changes

- **The env-configured model calls the Responses API.** `createChatModel` builds a `ChatOpenAI` with
  `useResponsesApi: true`. LangChain sends each model call's output, reasoning included, back on
  the next call, so a reasoning model keeps its reasoning through tool calls, state changes and
  parks, on every provider the endpoint serves. `ARCHMAX_API_MODE=chat` keeps chat completions,
  where the reasoning is not kept. `ARCHMAX_REASONING_EFFORT` sets the effort; set with `chat`,
  assembly warns once. See [model endpoint](/reference/configuration/#model-endpoint).
- **No reasoning passback.** The 2.1.0 rewrite that copied `reasoning_content` back onto chat
  completions requests is removed. The harness touches no provider's reasoning fields.
- **No prompt caching in the harness.** `promptCache` on `createAgent`, `settings.prompt_cache` in
  `workflow.yaml`, `ARCHMAX_PROMPT_CACHE` and `ARCHMAX_PROMPT_CACHE_TTL` are removed, with the cache
  markers they placed. A `settings.prompt_cache` is now an unknown-key load error.
  `machinePromptCacheSettingsSchema` and `MachinePromptCacheSettings` leave
  `@archmax-ai/harness/spec`, and the `prompt-shaping` event carries only `withheld`. The system
  message keeps its static block first, so a provider's own caching still serves it. Behind
  LiteLLM, its `enable_anthropic_prompt_caching` caches Claude. See
  [prompt caching](/guides/token-efficiency/#prompt-caching).

### Migrating from 2.6

1. **Delete the caching settings.** Remove `settings.prompt_cache` from every `workflow.yaml`, the
   `promptCache` option from `createAgent`, and `ARCHMAX_PROMPT_CACHE*` from your environment.
2. **Cache Claude at the endpoint.** Behind LiteLLM, set `enable_anthropic_prompt_caching: true`
   under `litellm_settings` (see [Behind LiteLLM](/reference/configuration/#behind-litellm)).
3. **On an endpoint without `/v1/responses`, set `ARCHMAX_API_MODE=chat`.**

## 2.6.0

A workflow no longer declares its own context bound.

- **`settings.context` is removed.** A workflow that declares it fails to load, naming the key.
  Deep Agents summarises a session's older conversation at its own defaults, and the stored
  conversation stays whole, so `SessionSummary.droppedMessages` is gone too, with
  `machineContextSettingsSchema`, `MachineContextSettings` and `CONTEXT_LIMIT_MIN` on
  `@archmax-ai/harness/spec`. A host whose sessions need to remember more than their conversation
  keeps that in a store of its own. See [a long session](/guides/token-efficiency/#a-long-session).

## 2.5.0

For sessions that never end: events reach a working agent, and a workflow bounds its own context.

- **`deliveries` on `createAgent`.** A host hands the runtime a `take(sessionId)` function, and a
  running turn takes the session's pending deliveries before each model call of an agent state and
  once more before it completes. Each is applied as a delivery into a park is, once, by the host's
  `sequence`; the session reports the highest applied as `deliveredThrough`. The `delivered` event
  gains `during` (`park` or `turn`) and `sequence`. See
  [an event that arrives while the session is working](/guides/sessions/#an-event-that-arrives-while-the-session-is-working).
- **`settings.context: { limit, keep }`.** A workflow declares, in tokens, when Deep Agents
  summarises a session's older conversation and how much of the newest it keeps. Under a declared
  bound the messages a summary covers also leave the stored conversation the next time the session
  takes input, counted as `droppedMessages`. Without the key nothing changes. Removed in 2.6.0.
- **`messageCheckpoints: "whole"` on `createAgent`.** Deep Agents 1.17 checkpoints messages as
  deltas. A host that reads raw checkpoints, or keeps only a session's newest one, asks for every
  checkpoint to carry the whole list. See
  [`messageCheckpoints`](/reference/public-api/#messagecheckpoints-what-a-checkpoint-carries).
- **Every model call of a turn is metered.** A call made around a state's own, whose answer is no
  message of the session, used to go unreported: Deep Agents' summary of the older conversation
  above all, which a context bound makes frequent. Each is now a `model-usage` event flagged
  `auxiliary: true`, priced like any other and counted in the session's `usage`. A host that sums
  the events needs no change. See
  [which calls are reported](/guides/token-efficiency/#which-calls-are-reported).
- **`parseWaitDuration` on `@archmax-ai/harness/spec`.** The grammar `archmax_wait` reads a
  relative `until` in (`30m`, `2h`, `1d`), for a host that takes a span in the same spelling.
- **An arrival's note stays small.** An `[event]` note carries a delivered value up to 400
  characters and names a longer one with its length; the agent reads it with
  `archmax_get_variables`. This also applies to a delivery into a park.

## 2.4.3

A fix: Claude over an OpenAI-compatible endpoint caches the session's messages.

- **The session's messages are cached, not only the static prefix.** On a `ChatOpenAI` serving
  Claude (a LiteLLM proxy, OpenRouter), every model call used to read only the tools and the static
  system block from the cache, and paid the full input rate for the earlier turns and the turn's
  own tool calls and results. Each call now also marks its last message and the message that opened
  the turn, so it reads what the call before it sent and writes only what is new. Every user and
  tool message is sent as content blocks; the session's transcript stays unmarked. Nothing to
  configure: `promptCache` and `ARCHMAX_PROMPT_CACHE` govern the new markers. See
  [prompt caching](/guides/token-efficiency/#prompt-caching).

## 2.4.0

One tool through several connections.

- **`toolConnections` on `createAgent`.** A host declares the argument a tool takes its connection
  in, `{ rest__request: "connection" }`. An allow or forbid entry's `connection` is then part of
  what it matches: a state lists the tool once per connection, each entry with its own guards, and
  a denial naming a connection denies only the calls through it. A call that leaves the argument
  out runs through the state's one connection, and is refused, naming them, where the state grants
  several. Disclosure shows `rest__request(connection=nominatim)`. Declaring one of the runtime's
  own tools throws the new `ToolConnectionsError`, and `validateWorkflow` takes the same
  declarations. A tool not declared is governed as before. See
  [one tool through several connections](/guides/workflow-machine/#one-tool-through-several-connections).

## 2.3.0

A code state can say something to the person.

- **`archmax_add_message({ text })`.** A code state's script adds a message to the session: an
  assistant message, part of the turn's `reply`, reported as an `agent-text` event, read by the
  agent on its next model call and by a later state's history. The messages land when the run
  settles, ahead of the move's note; a failed run's are discarded with its move, and a raise keeps
  them. A terminal code state can now answer a request with no model call at all. See
  [saying something to the person](/guides/automated-states/#saying-something-to-the-person).
- **The automated control sets split.** `STATE_TYPE_TOOLS.code.controls` gains
  `archmax_add_message` and `STATE_TYPE_TOOLS.grader.withheld` gains it, so the two entries no
  longer match: a grader never speaks in the session, and a grader state whose `tools.allow` names
  the tool is an `archmax validate` error. `HARNESS_CONTROL_TOOLS` holds ten tools. See
  [what each state is offered](/guides/automated-states/#what-each-state-is-offered).

## 2.2.0

The harness reports its work as OpenTelemetry spans and metrics.

- **Every turn, state visit, model call and tool call is a span.** A turn is an
  `invoke_agent <workflow>` span in the context it is invoked in. Each visit to a state is a
  `state <slug>` span, each model call a `chat <model>` span, a grader's included, and each tool
  call an `execute_tool <tool>` span, a script's and a grader's included. A sub-workflow's child
  turn nests under the call that dispatched it. Names and attributes follow the GenAI semantic
  conventions. Spans carry metadata only: slugs, models, tokens, cost, durations, outcomes and the
  ids the events carry. See [telemetry](/guides/telemetry/).
- **The GenAI client metrics.** Every model call records `gen_ai.client.operation.duration` and
  `gen_ai.client.token.usage`. See [metrics](/guides/telemetry/#metrics).
- **`@opentelemetry/api` is a peer dependency** (`^1.9.0`). npm 7 and later and pnpm install it
  with the harness; with Yarn, or pnpm with `auto-install-peers` off, add it yourself. The harness registers no SDK. A host that
  registers none sees no change. See [installation](/getting-started/installation/).

## 2.1.0

Path governance closes four gaps, thinking-mode endpoints get their reasoning back, and the
harness moves to Deep Agents 1.16.

- **A path a host would rewrite is refused.** A tool path holding a backslash, a control or
  invisible (format) character, or a space at either end of a segment is refused by the kernel
  (`tool.path-form`), and the workspace router refuses it with `WorkspacePathFormError`, so a
  spelling a host normalizes differently cannot reach a path the guard never saw. See
  [allow entries](/reference/machine-spec/#allow-entries).
- **A path naming the session's own folder is refused.** A path whose first segment is the bound
  session's id is refused (`zone.session-folder`). The runtime's own writers are unaffected.
- **Scripts list what the model lists.** Code-state scripts and graders get the same skill and
  mount redaction as the model, and a root-wide `grep` or `glob` leaves out `checkpoints/` and
  `artifacts/` while a session is bound.
- **A path guard variable must name a path.** A `${{…}}` reference standing for whole segments
  of a path guard (`${{dir}}/**`) that resolves to an empty value, `.` or `/` leaves the guard
  unresolvable, which ends the session (`tool.unresolved-variable`), and `archmax_set_variables`
  refuses to set such a value.
- **Thinking-mode endpoints get their reasoning back.** The env-configured model
  (`createChatModel`) sends each assistant turn's `reasoning_content` back on the next request,
  and an empty one on the runtime's own notes, once any turn in the request carries reasoning.
  DeepSeek in thinking mode no longer refuses the follow-up call; a request with no reasoning
  goes out as before. See [model endpoint](/reference/configuration/#model-endpoint).
- **Deep Agents 1.16.3.** The langchain group moves to deepagents 1.16.3, langchain 1.6.3,
  `@langchain/core` 1.3.6, `@langchain/langgraph` 1.7.3 and `@langchain/openai` 1.8.2, within
  the existing ranges. A governed agent's `write_todos` guidance leaves out langchain's
  "Finishing a task" and "When You Finish" sections, which tell the model to end on a text
  answer; a plain agent keeps them. Deep Agents now adds one `after_agent` step to every turn,
  which counts toward the [`recursionLimit`](/reference/machine-spec/#budget).
- **Dependencies.** The js-yaml (under gray-matter) and brace-expansion advisories are cleared.

## 2.0.1

A fix: a wildcard denial no longer strands a state.

- **A wildcard no longer reaches `archmax_advance`.** `tools: { forbid: ["*"] }` used to refuse
  the advance too, so the state could never leave. `*` now means every tool except
  `archmax_advance`, bare or guarded, in either position, inherited or not, and a bare `*` leaves
  only the advance offered. A bare `archmax_advance` entry is a load error, replacing the
  `validate` error for `forbid_always: [archmax_advance]`. A guarded one,
  `{ tool: archmax_advance, args: { to: [x] } }`, still blocks the advances it matches. See
  [denial](/reference/machine-spec/#toolsforbid_always--toolsforbid-denial).

## 2.0.0

A smaller schema and a smaller first example. Upgrading from 1.x means deleting `maxTurns`,
describing the edges that need it and renaming two imports, in [three steps](#migrating-from-1x).

### Breaking changes

- **A state's `budget` no longer counts model calls.** `budget.maxTurns` is removed, with the
  per-state count behind it. A turn is bounded by LangGraph's `recursionLimit`, 400 unless the config
  you pass sets one, and reaching it ends the session `failed` with `recursion-limit`. A grader's
  own run is bounded by the same limit and by its `budget.timeoutMs`. A state's `budget` keeps
  `timeoutMs` and `maxParks`, and `maxTurns` is an unknown key. See
  [`budget`](/reference/machine-spec/#budget).
- **An edge is described wherever it is chosen.** The undescribed edge of 0.8.0, which routed on
  its target's instructions, is gone. An edge may now go undescribed only as an agent state's
  single transition into another agent state, out of a state with `instructions`: there is nothing
  to choose, the agent takes it as soon as those instructions are done without asking anyone
  whether to move on, and nothing of the target is shown. Every other edge needs a non-empty
  `description`: one of several, any edge of a human, grader or code state (a code state's
  included, which 0.8.0 exempted), an edge into one, and an edge back into its own state. Each
  refusal names the edge and says why. See
  [a lone edge between agent states](/reference/machine-spec/#a-lone-edge-between-agent-states).
- **One tool table per state type.** `@archmax-ai/harness/spec` exports `STATE_TYPE_TOOLS`, each
  state type's `controls` and `withheld` tools, and `TASK_TOOL`. `ALWAYS_ALLOWED_TOOLS` and
  `UNGRANTABLE_TOOLS` are removed. What each state is offered is unchanged. See
  [tool tables](/reference/public-api/#tool-tables).

### Fixes

- **A note reads as one sentence.** The note a grader or a code state leaves on a move added a full
  stop after a reason that already ended in one.

### Dependencies

- **`just-bash` is no longer installed.** Nothing in the package imported it, so an install pulls
  in 69 fewer packages.

### Examples and documentation

- **`examples/refund/`** is a refund desk in four states, run from a short Node program: an agent
  decides with a host tool, a code state checks the decision, a grader checks the email, and the
  agent sends it with a second host tool. The README and the
  [quickstart](/getting-started/quickstart/) walk through it, and a test holds their code to the
  example's files. `examples/customer-support/` stays the workspace for the CLI.
- **The guides and reference pages are rewritten** around one example per idea, and the authoring
  skill is a third of its former length: one reference per task, one code-state script and one
  grader.

### Migrating from 1.x

1. **Delete every `budget.maxTurns`.** Where a turn legitimately needs more steps, pass a larger
   `recursionLimit` in the config of `agent.workflow.send(sessionId, input, config)`.
2. **Describe the edges that need it.** Run `archmax validate`: each undescribed edge it refuses
   needs a `description` saying when to take it, such as "Refunds over $50", a code state's
   transitions included. An agent state's single edge into another agent state may stay
   undescribed.
3. **Rename the tool sets.** Replace `ALWAYS_ALLOWED_TOOLS.has(name)` with
   `STATE_TYPE_TOOLS.agent.controls.has(name)`, and `UNGRANTABLE_TOOLS.has(name)` with
   `name === TASK_TOOL`.

## 1.1.0

An additive release: a signature entry can say what its value must look like.

- **Rules on signature entries.** A typed `requires`/`returns` entry may declare
  rules beside its `type`, spelled as JSON Schema's keywords: `format` (`email`,
  `url`, `phone`), `pattern`, `minLength`/`maxLength`, `enum` and `content` on
  `string`; `minimum`/`maximum` on `integer` and `number`, on `date` (a date or
  `today`) and on `date-time` (an instant or `now`); `minItems`/`maxItems` on
  `array`; `accept` and `maxSize` on `file`. A rule is held wherever the type is:
  at the start, at the write, at completion, and at a delegation call and its
  settle, each refusal naming the variable and what it must be
  (`'quantity' must be at most 100`). Each entry reports the first rule it breaks.
  A rule on a type that does not take it, `format` with `pattern`, a pattern that
  does not compile, and inconsistent bounds are load errors. See
  [rules](/reference/machine-spec/#rules).
- **A linear-time pattern engine.** A `pattern` is matched by RE2 (`re2js`, pure
  JavaScript), never by a backtracking `RegExp`, so no input can make a check
  take exponential time. A pattern must also compile as an ECMA-262 `u`
  expression, so a JSON Schema validator reads it the same way.
- **`content` is a declaration.** It is carried and mapped to `contentMediaType`;
  the runtime checks and sanitises nothing for it.
- **The prompt names the rules.** The agent sees an entry's rules after its type:
  `contact (string; an email address; at most 80 characters) — …`. An entry
  without rules renders as before.
- **Public API.** `signatureValueIssues(entries, values, options?)` takes an
  optional `options.now` for `today` and `now`. Its `invalid` issue carries an
  optional `rule`, so every site that filters `kind === "invalid"` enforces rules
  unchanged. `signatureJsonSchema` maps each rule JSON Schema can express (date
  bounds, `accept` and `maxSize` are left out). New on the root and on
  `@archmax-ai/harness/spec`: `SIGNATURE_FORMATS`, `SIGNATURE_CONTENTS`, and the
  types `SignatureRules`, `SignatureRuleName`, `SignatureFormat`,
  `SignatureContent` and `SignatureValueOptions`. See
  [building a host schema from a signature](/reference/public-api/#building-a-host-schema-from-a-signature).
- **Compatibility.** An entry without rules parses, maps and checks exactly as in
  1.0.0, with the same messages. An older SDK refuses the rule keys, so a
  workflow that declares a rule cannot be loaded by 1.0.x.

## 1.0.0

A breaking release: checking a state's work moves out of hooks and onto the graph.

- **Grader and code states.** Two new state types, the **automated states**, are run by the
  runtime itself:
  - `type: grader` runs a grader, an isolated subagent whose criteria are the state's
    `instructions`. It decides with `archmax_advance`, onward or back to the state that did the
    work with what to change, or ends the session with `archmax_raise`. Its `budget.maxTurns`
    and `budget.timeoutMs` bound its own run, and its `model` is resolved under the new `grader`
    model role.
  - `type: code` runs the file its new `script` key names, `scripts/<file>.js` in
    `workflows/<slug>/scripts/`, in the sandbox. The default export receives
    `{ state, trigger, variables, tools }` and moves the session with
    `tools.archmax_advance({ to, reason })` or `tools.archmax_raise({ code, reason })`. Its
    return value is not read.

  Both read the session with the new `archmax_get_history` tool, which returns
  `{ messages, trail }`: the whole transcript, a tool message carrying its call's result inline,
  and the whole trail, read from the checkpointed session rather than the request a summary
  shortened for the model. A script calls it as `tools.archmax_get_history()`; a sandbox tool
  called with no argument is called with `{}`. Both automated types get one control set:
  `archmax_advance` (absent in a terminal state), `archmax_raise`, `archmax_get_variables`,
  `archmax_set_variables` and `archmax_get_history`, the last offered in no agent or human state.

  An automated state runs on entry, in place of the agent's next model call, and a chain of code
  states makes no model call at all. It is offered exactly its own state's tools, never
  `write_todos`, `archmax_eval`, `archmax_run`, `archmax_wait` or `archmax_reset`, and cannot
  park. A move leaves a `grader` or `code` runtime note carrying the reason to the next state, and
  a trail step of the same kind. A non-terminal automated state that finishes without deciding
  fails closed through `on_error`, an error after an advance discards the move, and a terminal
  code state completes the session when its script returns: approving into one ends the session
  with no further model call. See [grader and code states](/guides/automated-states/).
- **Breaking: hooks are removed.** `before` and `after` are no longer state keys. A workflow that
  still declares either fails to load, and `archmax validate` fails, with the unrecognized-key
  error naming the key and its path. With them go:
  - the `{ script }`, `{ rubric }` and custom hook kinds, and the verdicts `ok`, `correct` and
    `veto`;
  - `max_iterations` and every retry budget. A grader that gives up after N rounds says so in its
    `instructions` and counts the rounds from the trail;
  - the root `extensions` block, and `createAgent`'s `hookExecutors` option with its
    `HookExecutor` type;
  - the checkpointed `iterations` and `beforeDone` channels, and the `after` runtime note kind;
  - a hook's `toolCalls(filter?)`, the `ToolCallRecord` and `ToolCallFilter` types, and the visit
    log behind them. An automated state reads the whole session with `archmax_get_history`
    instead: `{ messages, trail }`, each tool result inline in its tool message. See
    [the history](/guides/automated-states/#the-history).
- **Breaking: the turn budget is removed.** The root `budget.maxModelCalls` and its turn budget
  are gone, with the prompt's "calls left" warning and the `on_error` route for an exhausted turn.
  A turn is bounded by LangGraph's `recursionLimit`: 400 graph steps by default; set your own in
  the invoke config. A turn that hits it ends the session `failed` with `recursion-limit`. A
  state's `maxTurns`, `timeoutMs` and `maxParks` are unchanged. **Migrate** by deleting the root
  `budget` key: declaring it is now an unknown-key load error (`Unrecognized key: "budget"`). See
  [`budget`](/reference/machine-spec/#budget).
- **Breaking: a turn's `reply` is every text of the turn.** `reply` is every assistant text of the
  turn, in order, joined by a blank line, and `""` when the turn said nothing. 0.9.0's rule that
  dropped a draft a completion check asked to revise is gone, and no other revision rule takes its
  place: a draft a grader or code state sent back stays in the reply beside the corrected one.
  See [`Agent`, in detail](/reference/public-api/#agent-in-detail).
- **An edge into a grader or code state needs a description.** An undescribed edge routes on its
  target's instructions, which the agent is then shown. A grader's instructions are its criteria
  and a code state has none, so `validate` refuses an undescribed edge into either. A code
  state's own edges may go undescribed: its script routes on them.
- **Breaking: runtime contract 3.** `runtime.version` is `"3"`, and an omitted `runtime` block
  resolves to it. A workflow declaring `"1"` or `"2"` fails assembly with
  `UnsupportedRuntimeContractError` and fails `archmax validate`, naming the supported contract.
  The sandbox contract is 3 too, with the contexts `ptc` (the agent's scripts) and `code`.
- **Breaking: an agent's script reaches only its state's tools.** In `archmax_eval` and
  `archmax_run`, `tools.<name>` for a tool outside the active state's surface is now `undefined`,
  as the listing already said. It used to be a function that governance then refused. A script
  that caught that refusal now tests `typeof tools.lookupOrder === "function"` or
  `"lookupOrder" in tools`. No script runs on runtime authority any more: the `lifecycle` origin
  is gone, and the one read the runtime makes on its own authority is its check of a `file` value.
  See [the code interpreter](/guides/code-interpreter/#two-entry-points-one-sandbox).
- **Breaking: the `rubric` model role is now `grader`.** `ModelRole` is
  `"agent" | "judge" | "grader"`. A grader state's model is `modelFactory("grader", env, id)`, `id`
  being the state's `model`, else `settings.model`, and its calls are reported as `model-usage`
  under the grader state. See
  [`modelFactory`](/reference/public-api/#modelfactory-pluggable-model-provider).
- **Breaking: events.** `hooks-summary`, `hook-start`, `hook-output`, `hook-passed`,
  `hook-verdict`, `hook-rejected`, `rubric-start` and `rubric-result` are removed. New:
  `code-start { state, script }`, `code-output { state, line }`,
  `code-result { state, status, durationMs, reason? }`, `grader-start { state }` and
  `grader-result { state, status, durationMs, reason? }`. The CLI's state flow renders a code
  state's run as `› code <script>` and a grader's as `› grader grading`. See
  [the event stream](/reference/public-api/#lifecycle-event-stream).
- **Breaking: exports.**
  - The root drops `normalizeHooks` and `RubricDeclaration`.
  - `@archmax-ai/harness/spec` drops `hookSchema`, `hookSpecSchema`, `rubricDeclarationSchema`,
    `specExtensionsSchema`, `Hook`, `HookSpec`, `SpecExtensions`, `RubricDeclaration`,
    `normalizeHooks`, `hookKind`, `hookValue`, `HOOK_SIDECAR_KEYS`, `HOOKS_DIR`,
    `resolveHookScript`, `workflowBudgetSchema` and `WorkflowBudget`. It adds
    `codeScriptPathSchema`, `SCRIPTS_DIR` and `resolveCodeScript`.
  - `@archmax-ai/harness/sandbox` drops `ok`, `veto`, `correct`, `defineHook`, the `Hook*` types,
    `ToolCallRecord` and `ToolCallFilter`. It exports exactly `defineCodeState`, `CodeStateInput`,
    `CodeStateArgs`, `CodeStateFn`, `HistoryMessage`, `SessionHistory`, `TrailStep` and
    `SandboxTools`.
  - `TrailStep.kind` and `RuntimeNoteKind` gain `grader` and `code`.

  See [the public API](/reference/public-api/#the-complete-public-surface).
- **Cases read automated states from what they committed.** `reachedState`, `trail` (with
  `kind: grader` or `kind: code`), `raised` and `ranWorkflow` see an automated state's moves, raises
  and dispatches. `calledTool`, `notCalledTool` and `usedNoTools` read the agent's transcript, which
  a grader's and a code state's calls never enter. Mocks answer their calls as they answer the
  agent's. See [testing workflows](/guides/testing/#assertions).
- **The reference workspace is converted.** `order-lookup` screens each request in the
  `screen-request` code state and sends a refused one to `decline`. It checks a refund decision in
  the `check-refund` code state before the human review, escalating after two send-backs it counts
  on the trail; `refund-closed` states the final decision in so many words. A live answer ends
  where it is given: `orders-question` is terminal, and so is the triggered `report-requested`. The
  grader sits on the triggered enrichment path, where no person is waiting: `enrich-order` records
  the fan-out script's `enrichments` and advances to the `review-enrichment` grader state, which
  reads `orders_to_enrich` and `enrichments` with `archmax_get_variables` and each returned
  `enrichment_file` with `read_file`, and approves into the terminal agent state
  `enrichment-reported` or sends the enrichments back to `enrich-order`, raising
  `enrichment-incorrect` after two send-backs. The `enrichment-fan-out` case pins that approval as
  a `grader` trail step.
- **A case's `succeeded` reads the action's outcome.** `succeeded: true` passes when the outcome is
  `completed`: not parked, raised, failed or rejected. It used to fail whenever any tool result in
  the transcript had error status, so an agent's recovered `ls` of a missing directory failed an
  otherwise completed turn, and a rejected turn whose tools all succeeded passed. A failure now
  says why: the session is parked, the turn did not complete, or the code and reason it raised.
  See [assertions](/guides/testing/#assertions).

**Migrating a workspace.** Work through each workflow, then run `archmax validate` and
`archmax test`:

1. **Pin the contract.** Set `runtime: { engine: archmax-harness, version: "3" }`, or remove the
   block.
2. **A `before` check becomes a code state in front of the state.** Declare
   `type: code` with `script: scripts/<check>.js`, with a transition to the state it guarded and
   one to wherever a refusal goes, such as a terminal agent state that tells the person why. When
   the state was a trigger's entry, move its `triggers:` onto the code state.
3. **An `after` check becomes a code state behind the state.** Point the state's transition at the
   code state, and give the code state an edge onward and an edge back to the state.
4. **Rewrite each hook script as a code-state script.** Move it from `workflows/<slug>/hooks/` to
   `workflows/<slug>/scripts/` and replace `defineHook` with `defineCodeState`. Then:
   - `return ok()` becomes `await tools.archmax_advance({ to: "<next state>", reason })`;
   - `return correct(reason)` becomes an advance back to the checked state with that reason, which
     the agent reads as a `code` note;
   - `return veto(reason)` becomes an advance to the state that handles the refusal, or
     `await tools.archmax_raise({ code, reason })`.

   The input is `{ state, trigger, variables, tools }`, with no `phase`, `from`, `to`, `reason`,
   `messages` or `toolCalls`. A hook's `messages`, `toolCalls` and the move that led here become
   `const { messages, trail } = JSON.parse(await tools.archmax_get_history())`: read the move from
   `trail`, and a tool's result from its tool message's `text`, matched to the call by `id`. The
   script no longer runs on runtime authority, so grant the code state every tool, skill and mount
   the script reads, and write variables with `tools.archmax_set_variables`.
5. **A rubric becomes a grader state behind the state.** The rubric's `instructions` become the
   grader state's, rewritten to decide with `archmax_advance` (onward when the work passes, back
   to the graded state with what to change when it does not) instead of returning a verdict. Its
   `model` becomes the state's `model`. Replace `max_iterations: N` with a sentence in the
   instructions: count the trail's `grader` steps back into the graded state, and raise after N.
   Tell the graded state's agent to advance to the grader, and to fix the work when it is sent
   back. To end right after an approval, approve into a terminal code state. Every draft the
   agent writes stays in the turn's `reply`, so put the loop where no person is waiting on it.
6. **A terminal state's `after` hook** becomes a grader or code state the work advances into
   before that terminal state.
7. **Delete the root `budget` block.** `budget.maxModelCalls` is an unknown key now. A turn that
   needs more than 400 graph steps sets `recursionLimit` in the invoke config.
8. **In the host:** answer the `grader` role where a `modelFactory` answered `rubric`. Remove
   `hookExecutors`: a custom kind becomes a code state's script, with a host tool the code state
   grants for anything outside the sandbox, or a grader state. Move event consumers from `hook-*`
   and `rubric-*` to `code-*` and `grader-*`, and read the outcome of a run from its
   `code-result`/`grader-result` `status` and the `advance` or `raised` that follows.

## 0.9.0

- **Breaking: an outcome's `reply` is what the agent said this turn.** `reply` was
  the last assistant text in the session's whole history. Text the agent wrote next
  to an `archmax_advance` was lost whenever it wrote more in the next state, though
  the agent is told to put what a person should read in that message. A turn that
  said nothing repeated the previous turn's text. `reply` on an `Outcome` and on what
  `decide`, `reply` and `deliver` return is now every text of the turn, in order,
  joined by a blank line, and `""` when the turn said nothing. When a terminal
  state's completion check asks for a revision, the draft before it is dropped.
  `archmax decide` and `archmax deliver` print this reply. **Migrate** a host that
  wants the last thing the session ever said to `lastAgentText(outcome.messages)`.
  See [`Agent`, in detail](/reference/public-api/#agent-in-detail).
- **A case's `grade` is given the action's own reply.** The grader's reply section
  was the session's last text, so a step whose turn said nothing was graded on an
  earlier turn's answer. It is now what that step's action said. The record beside
  it still covers the session so far. See
  [what the grader sees](/guides/testing/#what-the-judge-sees).
- **`dispose` frees a session's checkpoints from memory.** The default checkpointer
  writes every checkpoint to the session store and also kept it in memory. Only
  `sessions.delete` cleared that copy, so a long-running host that disposed its
  finished sessions still grew with every session until it ran out of memory.
  `agent.dispose(sessionId)` now drops the session and every child session under
  it from memory, on a governed and a plain agent alike. The records stay in the
  store, and the session's next turn loads them back from there, as after a
  restart. A caller-provided `checkpointer` is left alone. See
  [session storage](/reference/public-api/#session-storage-sessionstore-and-the-sessions-handles).
- **Breaking: a turn is bounded as a whole.** A state's `maxTurns` starts over on
  every entry, so an agent cycling between two states never exhausted it and ran
  until LangGraph's recursion limit threw. A new root `budget: { maxModelCalls }`,
  50 by default, counts the model calls of one turn across every state. Its
  exhaustion routes through `on_error`, else ends the turn rejected. Near the end,
  the agent is told how many calls are left. The turn's step limit now follows the
  budget, so the budget runs out first. **Migrate** a workflow whose turns
  legitimately make more than 50 model calls by raising `budget.maxModelCalls`.
  Removed in [1.0.0](#100).
- **A turn that throws no longer strands its session.** A turn that threw (a model
  provider failing, the step limit, a cancellation) left the session `running`, and
  every later message was refused with `SessionNotResumableError`. The session now
  ends `failed` with the exit code `turn-error`, `recursion-limit` or
  `turn-cancelled`, the original error still reaches the caller, and the next
  message starts a fresh turn. A session already stranded by an earlier version
  stays so until `sessions.delete`. See
  [a turn that throws](/reference/public-api/#a-turn-that-throws).
- **A session read while its first checkpoint is being written reads as new.** A
  read in that window, such as the next `send` after a cancelled one, crashed
  with a `TypeError` from LangGraph's in-memory saver.
- **Breaking: a hook sees its visit.** A hook's `messages` was the last 24
  entries of the transcript. Every control call costs two, so a few of them
  pushed a tool result, or the person's confirmation, out of sight, and hooks
  vetoed valid moves. `messages` is now the **visit**: everything since the
  session entered the state it is in, which can span turns, with no other bound.
  A tool entry in it carries its tool and call `id` with an empty `text`. The
  new `toolCalls(filter?)` resolves to the session's tool calls with their
  results, across every visit, each marked with its state and visit, and copies
  into the sandbox only what it returns. A rubric's `history` is the same visit,
  tool results in full; `userRequest` is unchanged. A `before` hook no longer
  reads the summarized request prepared for the model, so a summary never looks
  like the person speaking. **Migrate** a hook that read a tool result's text
  from `messages` to `toolCalls({ name })`, and a hook that read an earlier
  state's messages to a variable, a file or `toolCalls`. See
  [the history](/guides/automated-states/#the-history).
- **An `args` guard matches a non-path argument as written.** Every argument
  value was cleaned up as a workspace path before matching, so no URL guard
  could ever match (`https://…` became `https:/…`), a stored value could fail to
  match itself, and a guard resolving to an empty value failed the turn. Only an
  argument the tool declares as a path (else `file_path`) is canonicalized now;
  any other is matched as written, a denial on it also catches its path form, and
  `""` matches only an empty value. A grant on a non-path argument no longer
  admits a different spelling (a leading `/`, `//` or `./`). **Migrate** a host
  tool whose argument is a path by declaring it in `toolPaths`. See
  [tool governance](/reference/machine-spec/#toolsallow-closed-by-default-governance).
- **The prompt's clock can be pinned.** Every model call states the real date
  and time, so a case whose data carries dates drifted with the calendar, and a
  simulation's own "today" was contradicted on every call. `createAgent({ clock })`
  and a case's `clock:` key take an ISO 8601 date or a zoned date-time; every
  model call then states that instant in UTC, a case's key outranking the
  option. Only the prompt line is pinned: recorded timestamps, a park's
  `resumeAt` and the sandbox's `Date` stay real. Without either, nothing
  changes. See [`clock`](/reference/public-api/#clock-pinning-the-date) and
  [cases and the date](/guides/testing/#cases-and-the-date).
- **A state can own variables.** A lock makes a value final, so a session could
  not follow a person who changed their mind about a value a guard reads (the
  order to cancel), and an unlocked value meant nothing to a guard. A state's
  new `locks: [order_id]` makes it the owner: only it may write the variable, so
  changing it means going back there, where its rules apply again and every
  later guard reads the new value. It works for any variable, guarded or not.
  See [`locks`](/reference/machine-spec/#locks).
- **Breaking: `archmax_reset` releases the agent's locks.** A lock the agent set
  with `archmax_set_variables` used to survive a reset, so the restarted run
  could not decide that value again. A reset now unlocks it, keeping its value,
  and leaves every host lock alone. A lock the agent sets is recorded with
  `lockedBy: "agent"` on the variable. **Migrate** a value that must survive a
  reset by having the host seed it.
- **A rubric judges a turn against that turn's question.** A rubric's
  `userRequest` was the session's first message, so in a later turn the grader
  read turn 1's question and could refuse a correct answer to the current one.
  It is now the person's latest message, the one the reply answers. See
  [grading rubrics](/guides/automated-states/).

## 0.8.0

- **Breaking: a declared `tools.allow_always` replaces the default tools.** Every
  state used to have `ls`, `read_file`, `write_file`, `edit_file`, `glob`, `grep`,
  `copy_file`, `move_file`, `remove_file`, `write_todos`, `archmax_eval` and
  `archmax_run` without declaring them. These are now the **default tools**: the
  workflow-wide grant of a workflow that does not declare `tools.allow_always`.
  Such a workflow behaves exactly as before. A workflow that declares the key, an
  empty list included, is granted exactly what it lists, and a state's own
  `tools.allow` can still grant a default tool the list leaves out. A guard on a
  default tool in `allow_always` (`{ tool: write_file, paths: [reports/**] }`) is
  now enforced; `archmax validate` used to call such entries redundant or
  unenforced, and no longer warns about them. **Migrate** each workflow that declares
  `allow_always` (the authoring skill's old skeleton wrote `allow_always: []`):
  list the default tools it needs there, or remove the key to keep all of them.
  `archmax validate` now warns about a declared list that grants no default tool
  anywhere. See [`tools.allow_always`](/reference/machine-spec/#toolsallow_always).
- **The scratchpad and the offload areas follow the grant.** They stay open
  whatever a state's narrowing entry says, but only to a default file tool the
  state is granted (or a host's `essentialTools`), so they never make a withheld
  tool callable. See
  [tool governance](/reference/machine-spec/#toolsallow-closed-by-default-governance).
- **The prompt follows the grant.** The `write_todos` guidance is in the system
  prompt only when some state of the workflow is granted `write_todos`. The
  platform prompt no longer promises `archmax_eval` in every state or a
  `scratchpad/` that is always writable.
- **Breaking: `ESSENTIAL_TOOLS` is now `DEFAULT_TOOLS`.** The export names the set
  a workflow without `tools.allow_always` is granted. `createAgent({ essentialTools })`
  is unchanged: those host tools stay always on, whatever the workflow declares.
- New workflows list the default tools. The authoring skill's skeleton declares
  all twelve under `tools.allow_always`, and so do the example workflows.
- **A transition's `description` is optional.** An undescribed edge (no
  description, or an empty or blank one) routes on the target state's
  `instructions`. The edge's line carries them in place of a description, quoted
  and introduced as what the agent will do once there, and discloses nothing else
  of the target. Loading refuses an undescribed edge whose target has no
  instructions, and an undescribed transition of a human state, where the
  description is the decision's button label. Every spec that loaded before loads
  and renders unchanged. See
  [`transitions`](/reference/machine-spec/#transitions-the-only-part-of-the-graph-the-agent-sees).

## 0.7.1

- **A script reaches a tool by its own name.** The bridge keys each tool by its
  camelCased name, so `await tools.read_file({ … })` in an `archmax_eval` or
  `archmax_run` script, the spelling a model writes, was `undefined` and died with
  `TypeError: not a function`. A tool's own name now resolves to the same function
  as its camelCased key, governed and evented the same way; the listing still names
  only the camelCased keys, and a hook's `tools` is unchanged. See
  [the code interpreter](/guides/code-interpreter/#two-entry-points-one-sandbox).

## 0.7.0

- **Breaking: a hook reaches a governed mount only where its workflow grants it.**
  A hook runs on runtime authority, and the mount rule used to skip that authority
  entirely. One mount table serves a session and every child it dispatches, so a
  caller's `before` or `after` script could read a mount only a child grants, and
  write it where the host served it writable. A hook is now held to its workflow's
  grants, taken across every state rather than the active one. It reads a governed
  mount that `allow_always` or any state's `allow` names, and is otherwise refused
  with `mount.not-allowed`. It writes one only where a grant of the workflow asks
  `access: read_write`, and an `access: read` in `allow_always` narrows any mount for
  it, so the refusal is `mount.read-only`. A state's own `allow`, `forbid` and
  `access: read` still do not bind a hook. A `file` value is checked on the same
  authority, so a seed or return naming such a path is refused too. **Migrate** by
  granting the mount in the workflow: `mounts.allow_always: [name]`, or
  `{ mount: name, access: read_write }` where a hook writes. See
  [mount governance](/reference/machine-spec/#mountsallow_always--mountsallow-which-states-reach-a-mount).
- **A workflow's own `forbid_always` binds its own hooks.** `mounts.forbid_always`
  and `skills.forbid_always` reached a hook only as a caller's inherited denial, so a
  top-level workflow's hooks could read what its own lists denied. They now refuse
  the call with `mount.forbidden` or `skill.forbidden`, as the docs already said.
- **Breaking: a sub-workflow's unset returns reach its caller empty.** A child that
  finishes without setting some of its declared returns still completes. Its
  caller's `returns` now carries every declared name, each unset one as `null`,
  beside the `note` naming them. Before, an unset name was left out. A caller that
  tested for a key's presence now tests for `null`. See
  [returns](/guides/sub-workflows/#delegation-is-a-tool-call).
- **Breaking: a seed of a return lands unlocked.** A name in both `requires` and
  `returns` arrived locked, so a child could never write its result. A seed of a
  return now lands unlocked, whether it is a call argument, a host's `variables` or
  a delivery naming one. A later turn's seed leaves a value the session already
  holds in place. The agent may still lock a return with `lock: true` once it is
  final. A guard that reads a seeded return now reads a value the session can
  change until it is locked.
- **The prompt no longer reads as asking for returns up front.** Every state shows
  the trigger's returns. It now adds that each is set once its final value is
  known, that moving to another state does not need it, and that one is locked
  only when it is final.
  `archmax_advance` never checked the returns. A state's own `requires:` is still
  the only gate on leaving it. See
  [a return is owed when the session finishes](/guides/triggers/#a-return-is-owed-when-the-session-finishes).
- **Disposing a session can no longer end the host's process.** A host that called
  `agent.dispose(sessionId)` while a script's `tools.*` call was still pending freed
  the script's QuickJS context under the call. A host does exactly that in a `finally`
  around a cancelled `send`. When the call settled, `@langchain/quickjs` wrote its
  result into the freed context and threw where nothing could catch it. The
  unhandled rejection ended the Node process, and every turn running in it. A turn
  that ended while a timed-out script still awaited a call did the same. Disposal
  now abandons the calls still pending and frees the context once every call made
  from it has settled. `dispose` stays synchronous. See
  [cancelling a turn](/reference/public-api/#cancelling-a-turn).
- **A cancelled turn stops its scripts.** The `signal` a host passes to `send`
  reached a script's tools but not the script, so a cancelled script ran on until
  `timeoutMs`, and a retry in its `catch` could start a sub-workflow under the
  cancelled turn. The signal now reaches every `archmax_eval`, `archmax_run` and
  hook script of the turn, in the session and in its child sessions. The
  evaluation ends with an error at once. A `tools.*` call still pending fails with
  `the turn was aborted`, and any call the script makes after that is refused
  before it reaches the tool. A custom `sandboxRuntime` receives the signal as the
  third argument of `eval`. See
  [the code interpreter](/guides/code-interpreter/#a-script-lives-as-long-as-its-turn).

## 0.6.0

- **A host tool knows which session its call is made in.** `ToolContext` carries
  `sessionId`: inside a sub-workflow's child it is the child's own id, for a model's
  call and a script's alike. A session's files are stored under `<sessionId>/` in the
  session store, and that address is now a documented contract, so a host that reads
  or writes them through its own store handle keys them by `ToolContext.sessionId`.
  Keyed by the session the host sent the turn to, a child's files landed in its
  caller's folder, where the child's own `read_file` and `ls` never looked. The field
  is new and optional to read. See
  [host tools](/reference/public-api/#tools-toolpaths-host-tools-on-the-governed-workspace).
- **Breaking: a child session's id is its dispatch number.** A child is
  `<parent>~<n>`, `n` counting the parent session's dispatches from 1 across all its
  turns, and a grandchild is `<parent>~<n>~<m>`. The count is held in the parent's
  checkpointed state. Before, the `<state>:<workflow>:<ordinal>` ordinal restarted
  with every agent, so a host building an agent per turn could hand a second dispatch
  the child an earlier one parked on, its thread and its folder. The model's
  delegation calls in one batch are numbered in tool-call order, so a replayed node
  reaches the same children. `dispatchId` is the child's id below the root session
  (`1`, `1~1`) instead of a per-process `subwf-<n>`. `subRunIdentity` is gone;
  `dispatchIdOf` and `rootSessionIdOf` join the `spec` subpath. `sessionIdRejection`
  refuses a session id holding `~` in any shape but a child's. A session parked on a
  child before the upgrade still resumes it, under the identity its park recorded. See
  [what crosses, and what does not](/guides/sub-workflows/#what-crosses-and-what-does-not).
- **Breaking: a workflow writes a governed mount only where its own grants ask
  to.** A bare grant no longer takes the host's write posture: a governed mount is
  writable in a state when the host serves it writable, some grant of the same
  workflow says `access: read_write`, and no applicable grant says `access: read`.
  A mount table serves a session and every child it dispatches, so a route served
  writable for one workflow let every other workflow in the tree write it through a
  bare grant. Now each workflow writes only what its own grants ask for. A spec that
  wrote a writable governed mount through bare grants alone adds
  `access: read_write` to one of them. An ungoverned mount is unchanged. See
  [read or read/write](/reference/machine-spec/#read-or-readwrite).
- **XML and JSON read as text whatever the store labels them.** `read_file` refused a
  file its backend reported as `application/xml`, as a `+xml` or `+json` type, or as
  JSON with a `charset` parameter: it answered "is a binary file" and returned
  nothing. An object store labels a file by its registered type, so an Office
  document unpacked into the scratchpad could not be read, and so could not be edited
  as text. These types now read as text, for the model's `read_file` and a script's
  `tools.readFile`. Bytes and NUL-holding content are still refused. The defect dates
  from 0.4.0. See [the workspace](/guides/workflow-machine/#mount-governance).

## 0.5.0

- **A `file` signature type.** A `requires` or `returns` entry may declare `type: file`. Its value
  is a path from the workspace root, such as `scratchpad/attachments/invoice.pdf` or
  `skills/billing/assets/template.pdf`. `signatureJsonSchema` maps it to
  `{ type: "string", format: "file" }`, so a host can render a file picker, and
  `signatureValueIssues` checks the path's shape. Wherever a `file` value crosses a boundary (the
  start of a session, `archmax_set_variables`, completion, a delegation call), the runtime also
  checks that a file is there and that the session may read it. See
  [the signature](/reference/machine-spec/#the-signature-requires-and-returns).
- **Files cross a sub-workflow boundary as copies.** A `file` argument is copied into the child's
  own `scratchpad/attachments/`, and the child is seeded with that path. A `file` return is copied
  back into the caller's `scratchpad/attachments/` under a name nothing there holds: a second
  `report.pdf` becomes `report-1.pdf`, including when concurrent calls return at once. See
  [passing files](/guides/sub-workflows/#passing-files).
- **A child's file space is its own, and the docs now say so.** A child session has always
  resolved its paths inside its own session, but the sub-workflows guide said a child's files came
  back to the caller, and the authoring skill said a child shared its parent's session and run
  zone. Both now describe the separate session, and a test pins it. See
  [what crosses, and what does not](/guides/sub-workflows/#what-crosses-and-what-does-not).
- **Hosts and the CLI hand a session files.** `TurnInput.files` maps a variable to
  `{ name, content }`. The runtime places the bytes in the session's `scratchpad/attachments/` and
  seeds the variable with the path. `archmax run` takes a repeatable
  `--file <variable>=<path>` built on it. See
  [sessions](/guides/sessions/#files-handed-to-a-session).

- **No reset just to stay put.** The platform prompt told the agent when to call `archmax_reset`
  but never when not to, so it reset on follow-ups the current state could serve. In a workflow
  whose entry state is terminal, such as a one-state chat, "a terminal state never serves a
  follow-up" sent it back to the state it was already in on every new message. The prompt now
  says that a state that can serve the message answers it there, and that a reset never helps
  while the session is still in the state the conversation began in. It also lists a terminal
  entry state among the cases that take no reset, which is where the per-turn state block already
  stayed silent. `archmax_reset`'s description says the same in one clause. See
  [waiting is not finishing](/guides/sessions/#waiting-is-not-finishing).
- **The title follows the conversation, not its latest message.** The agent renamed sessions on
  follow-ups because the prompt asked for an update "when the task turns into something the old
  title no longer describes", and the model judged that against the last message. The prompt now
  asks for a rename only when the conversation as a whole has moved to a different subject. A
  follow-up, a detail, a correction or a side question on the same subject keeps the title, and a
  rename names what the whole conversation is about. The `title` sentence in
  `archmax_set_variables`' description sets the same bar. A sub-workflow's child still reads
  neither. See [two reserved names](/guides/workflow-machine/#two-reserved-names).
- Prompt and description text only: the runtime accepts and refuses exactly what it did. A
  workspace that overrides the platform prompt with `.platform/system/GRAPH_STATE.md` keeps its
  own text.

## 0.4.2

- **`grep`'s `max_count` reaches the store.** Deep Agents passes a search's cap to the backend as a
  fourth argument, and the workspace's wrappers took three, so neither the agent's `max_count` nor
  Deep Agents' default of 1,000 matches ever applied. The store returned every match, and only Deep
  Agents' 80,000-character limit on the answer cut it short. The session zone, every mount and
  every `mountSubtree` mount now forward it, and a search addressed at a `searchable: false` mount
  is capped even when its store ignores the cap. **For hosts:** a custom store's `grep` now
  receives `maxCount`. See
  [session storage](/reference/public-api/#session-storage-sessionstore-and-the-sessions-handles).
- **No more "could not prune" warning.** The harness cut Deep Agents' `task` guidance out of the
  system prompt, but Deep Agents 1.13 never adds that guidance. The pruning found nothing and warned
  on every governed assembly. It is gone. The prompt is unchanged with one exception: the pruning
  also collapsed runs of three or more line breaks, so authored prose holding such a run now
  reaches the model as written. The `prompt-shaping` event still names the withheld tools.
- **Deep Agents 1.13.4 or later.** The `read_file` description the harness rewrites exists only in
  1.13, so the dependency floor is now `^1.13.4`. The harness also stopped passing
  `generalPurposeAgent: false`, which is not a `createDeepAgent` parameter and never had an effect.
  As before, a plain agent is offered Deep Agents' `task` tool with its general-purpose subagent,
  and a governed agent never is. See
  [`Agent`, in detail](/reference/public-api/#agent-in-detail).
- **What Deep Agents adds per model is now documented and pinned by tests.**
  - A model with a Deep Agents harness profile gets that profile's prompt suffix, and
    `createDeepAgent` has no per-agent opt-out. A Codex model reached through `initChatModel` is
    told to "bias to action", against every human state. The env-configured `ChatOpenAI` is not
    affected: Deep Agents reads no model id from it.
  - `ChatAnthropic` and `ChatBedrockConverse` are cached by Deep Agents' own middleware even with
    `promptCache` off. On `ChatAnthropic`, Deep Agents also places a breakpoint on the volatile
    block.

  See [what the model reads](/guides/token-efficiency/#what-the-model-reads-in-order) and
  [prompt caching](/guides/token-efficiency/#prompt-caching).

## 0.4.1

- **A store without the protocol's optional methods works again.** Deep Agents makes
  `downloadFiles`, `uploadFiles` and `delete` optional and checks for them, and 0.4.0's workspace
  defined all three and threw where a store had none. Deep Agents' skills loader reads each
  `SKILL.md` through `downloadFiles` when the backend has one, so a plain agent over such a store
  found no skill. Now `downloadFiles` is always present and reads a store without it through
  `readRaw` (exact bytes, or `permission_denied` for text whose decoding replaced bytes).
  `uploadFiles` is present when the session store has it, and a mount without it refuses that file.
  `delete` answers an error. Nothing throws for want of a method. See
  [raw bytes and deletion](/reference/public-api/#session-storage-sessionstore-and-the-sessions-handles).
- **`remove_file` is the only way to delete a file.** Because 0.4.0's workspace could delete, Deep
  Agents registered its own `delete` tool, which removes a folder and everything under it. A plain
  agent was shown it beside `remove_file`. Deep Agents is now handed the workspace without `delete`,
  so that tool is neither shown nor able to delete.
- **The scratchpad opens only the always-on tools.** `scratchpad/` and the offload areas were open
  in every state to any tool that declared paths, ahead of the state's grant, so declaring a granted
  host tool's paths made it callable everywhere on scratchpad paths. They are now open only to the
  essential tools: the file tools, the file operations and your `essentialTools`. Any other tool
  needs its state's grant there as anywhere, so declaring paths only narrows. **For hosts:** a
  non-essential host tool that ran on scratchpad paths without a grant now needs one. See
  [file operations and path arguments](/guides/workflow-machine/#file-operations-and-path-arguments).
- **A path argument may hold a list of paths.** Each path of a list is governed with the argument's
  access, and a `paths:` guard tests each one: a grant needs every path to match, a denial any.
  Before, a list was not governed by the path rules, and a guard read it as one comma-joined
  string, so `paths: [attachments/**]` admitted `["attachments/a.txt", "contracts/b.docx"]`. A
  declared argument holding anything else (a number, an object, a list containing one) is refused
  (`tool.path-argument`). See
  [host tools](/reference/public-api/#tools-toolpaths-host-tools-on-the-governed-workspace).
- **The binary type table is exported.** `BINARY_MIME_TYPES` and `binaryMimeTypeOf` on
  `@archmax-ai/harness/spec` are Deep Agents' extensions whose `write` carries base64, so a host
  store honouring the convention uses the same table.
- **An out-of-turn tool context can be compared and logged.** Its throwing `workspace` property is
  non-enumerable, so a deep-equality check or a serializer skips it; reading it still says why.

## 0.4.0

- **File operations: `copy_file`, `move_file`, `remove_file`.** Three new always-on tools, in
  governed and plain agents alike, that work on one file without its content entering the
  conversation. `copy_file({ source, destination, overwrite? })` copies the bytes, text or binary
  (a `.png`, a `.docx`), creating the destination's folders. `move_file` takes the same arguments
  and writes the destination before removing the source. `remove_file({ file_path })` deletes a
  file. An existing destination is refused unless `overwrite: true`. Each answers with one line
  (`Copied …`, `Moved …`, `Removed …`, or `Error: …`), and scripts reach them as
  `tools.copyFile` and the rest. See
  [file operations](/guides/workflow-machine/#file-operations-and-path-arguments).
- **Path rules read each tool's declared path arguments.** The kernel used to apply its zone,
  mount, skill and inherited-denial rules to a fixed list of file tools and their one
  `file_path`/`path` argument. Every tool now declares its path arguments and how a call uses
  each (`read`, `list`, `search`, `write`, `remove`, `execute`), and every path rule reads the
  declaration. A call naming several paths is refused when any one is, and the refusal names the
  argument. A removal is refused wherever a write is. A `paths:` guard matches the tool's declared
  path arguments, so `{ tool: grep, paths: [...] }` now guards `grep`'s `path` (it used to match
  no call). A `paths:` grant needs every path to match and a `paths:` denial needs any, so
  `forbid: [{ tool: "*", paths: [secrets/**] }]` refuses a copy out of `secrets/` and into it.
  The built-in tools' verdicts are otherwise unchanged. See
  [`machine-spec`](/reference/machine-spec/#toolsallow-closed-by-default-governance).
- **Host tools are governed by their paths and handed the turn's workspace.** An
  `AgentToolDescriptor` may declare `paths`, or a host passes `toolPaths` to `createAgent`, and
  its path arguments are then governed like the built-ins'. Before, a host tool reading a file
  was bound by no path rule. Its handler gets a second argument, a `ToolContext` whose
  `workspace` is the turn's workspace: the host's mounts and the session zone, bound to the
  session, the instance `read_file` uses. The workspace now carries `downloadFiles`,
  `uploadFiles` and `delete` through every layer, and a read-only mount refuses an upload and a
  delete as it refuses a write. See
  [host tools](/reference/public-api/#tools-toolpaths-host-tools-on-the-governed-workspace).
  **For hosts:** a host tool named `copy_file`, `move_file` or `remove_file` is now refused at
  assembly (`ReservedToolNameError`), so drop your own. Declaring a built-in tool's paths throws
  `ToolPathsError`. The three schemas add about 2,250 characters to every model call.
- **A sub-workflow child goes straight to its work.** A one-state child spent two of its model
  calls on bookkeeping: it named its session, because the platform prompt's step 1 said it was not
  optional, and it read its inputs with `archmax_get_variables`, because its opening line told it
  to. A child's title is never returned and describes a session nothing lists, and its caller
  already held every input. A child's prompt now leaves out the "Name the run first" step and the
  paragraph on `title`, and its `archmax_set_variables` description no longer asks for one. Its
  opening message lists its inputs' values: strings JSON-quoted, numbers and booleans as written,
  up to 200 characters each and 1,000 in all. Any other input is named, with
  `archmax_get_variables` as the way to read it. A top-level session's prompt and its cacheable
  prefix are byte-identical. **For hosts:** a child emits no `title-set` unless its caller passed a
  `title`, and the `opening` note's text changes (its kind and shape do not). A workspace that
  overrides the platform prompt (`.platform/system/GRAPH_STATE.md`) should wrap its own title
  step in `<!-- top-level-only -->` / `<!-- /top-level-only -->` lines to get the same saving for
  its children. See [what the child's model reads](/guides/sub-workflows/#what-the-childs-model-reads).
- **A child short of its `returns` comes back with what it set and a `note`, and a caller's
  successful retry recovers a failed delegation call.** A sub-workflow child that finished without
  setting every declared return used to fail its caller outright, after a full run, although its
  prompt said it "does not complete until every one is set"; the caller had to run it again. Now it
  completes, with no second attempt and no extra model call, and the call's `returns` carry the
  ones it did set plus
  `note: "Not all return variables were set by the sub-workflow: 'description' was not set."`. The
  calling agent decides what to do about the gap. A typed return holding a value of another type
  still fails the call (`invalid-return`), and a top-level session finishing short of its returns
  is still rejected. The rendered signature tells each which applies. On the calling side, a failed
  delegation call no longer commits a rejection that nothing clears. Each failed call is recorded
  with its arguments and stays the calling state's failure until a later successful call of the
  same workflow from the same state recovers it. One success recovers one failed call: the one
  whose arguments it repeats, else the oldest. A corrected retry therefore recovers, and a caller
  that retries and then finishes no longer routes through `on_error`, but two parallel calls that
  both failed need two successes. Another workflow's success, a sibling call in the same tool
  batch and a rejection with another cause recover nothing. The route names every outstanding
  failure with the arguments of its call. Two delegation calls failing in one tool batch no longer
  crash the turn with `InvalidUpdateError`. **For hosts and authors:** `note` is now reserved, so a
  trigger whose `returns` declares `note` fails to load: rename it. A routed delegation failure's
  reason now ends with `(called with {…})` naming the call's arguments. A mocked sub-workflow that
  omits a declared return answers with the `note` too, instead of failing. See
  [what `returns` enforces](/guides/triggers/#a-trigger-may-declare-its-signature) and
  [failure is always closed](/guides/sub-workflows/#failure-is-always-closed).
- **Reads are text only.** `read_file` on an image, audio, video, PDF or PowerPoint file used to
  hand the model the file as base64 in a multimodal block. An OpenAI-compatible tool message
  cannot carry that block, so the request failed or the model read base64. The bytes also landed
  in the session's checkpoints, in a script's `tools.readFile` result, and in `tool-result`
  previews. A binary file with an unknown extension (`.zip`, `.docx`, `.bin`) came back as
  decoded garbage. Both now return a notice instead:
  `Error: '<path>' is a binary file (<type>, <size>) and was not read; read_file returns text files only.`
  A file is binary by its type (as Deep Agents' `read_file` decides it) or by a NUL byte in its
  content. The `read_file` description the model is handed says so, in governed and plain agents
  alike. See [the workspace](/guides/workflow-machine/#mount-governance).
  **For hosts:** a model with vision still sees the images it reads, once the host turns on
  `images` (`createAgent({ images: true })`). The model's `read_file` of a PNG, JPEG, GIF or WebP
  then answers with one line, and the image is added to each later model request as a `user`
  message right after that batch of tool results. The image is read from the workspace for each
  request, so its bytes never enter the history, checkpoints, events or scripts. Earlier images
  stay attached (`keep`, default all), and one over `maxBytes` (default 10 MB) or deleted since
  is named in text instead. Without the option, and for PDFs, audio and video either way, a
  multimodal model no longer receives the file through `read_file`. See
  [`images`](/reference/public-api/#images-showing-the-model-the-images-it-reads).
- **The agent ends a failed task with `archmax_raise` instead of a reply.** On GPT-6 Luna, an
  agent whose work could not be completed explained the failure in a reply, which ends the
  session as a success: the e2e case for an order-store outage raised in 0 of 4 runs on 0.3.1's
  prompt. "When the work fails" is its own section of the platform prompt again; it bounds
  recovery to a retry or two and says to make the call in the same message as the explanation,
  and the tool description says that a reply which only explains the failure reports it as a
  success. The same case now raises in 9 of 10 runs, and no case that should complete raised.
  The prompt stays a fifth below 0.3.0's (1,787 tokens). See
  [ending a session as a failure](/guides/workflow-machine/#ending-a-session-as-a-failure).
- **The reference workspace asks for the follow-up call in the same message.** `refund-request`
  and `clarify` (and the clarify examples in the sessions guide and the authoring skill) now say
  to call `archmax_advance` or `archmax_wait` in the same message as the text for the person.
  With the wording "…, then call…", GPT-6 Luna wrote the text and stopped.
- **The agent e2e reruns a failed case once.** On a live model a case can miss a step it
  passes nine runs in ten; a failed case now runs once more on its own, and CI fails only when it
  fails again.

## 0.3.1

- **A sub-workflow child's streamed text is no longer reported as its caller's.** A child runs
  inside its caller's tool call and inherited the caller's callbacks, the handler of the caller's
  own stream among them, so every token a child's model produced was also emitted as an
  `agent-text-delta` of the calling state, with no `subWorkflowDispatchId`. Two children
  answering at once interleaved word by word into the caller's reply, and a caller's turn that
  failed while a child streamed finalized the child's text as the caller's `partial`
  `agent-text`. A child is now invoked without its caller's stream handlers: its text streams
  once, from its own session, tagged with the dispatch; the caller's deltas are its own. Every
  other callback a host hands down, a tracer included, still sees the child's runs. **For
  hosts:** the untagged duplicate of a child's text is gone and the event shapes are unchanged;
  a filter that dropped untagged deltas while a dispatch was open can be deleted. See
  [sub-workflow observability](/guides/sub-workflows/#observability).
- **The platform prompt says that text alone ends the turn.** GPT-6 Luna wrote the message a
  state asked for and stopped, without the `archmax_advance` or `archmax_wait` its
  instructions put after that message: a refund never reached its review, a clarifying question
  never parked. The prompt now says that a message without a tool call ends the turn and that the
  text and the call belong in the same message. A workspace that overrides the platform prompt
  (`.platform/system/GRAPH_STATE.md`) should add the rule.
- **The platform prompt is a fifth shorter** (2,232 → 1,771 tokens, `o200k_base`), with the same
  rules: repeated contrasts, generic tool-use explanation and rationale the model does not act on
  are gone, and waiting, deciding and failing are one list.

## 0.3.0

- **The agent can end a session as a failure: `archmax_raise({ code, reason })`.** A new control
  tool, offered in every state (terminal ones included) and never declared, for work that cannot
  be completed: a system the work depends on keeps failing, the thing asked about does not exist.
  `code` is the agent's own short token (`orders-unavailable`), `reason` says what failed. The
  call must stand alone in its message, and it ends the session at once with the new status
  `failed`: no further model call, no `on_error` route, no hook, no `returns` check, and a
  rejection still pending from earlier in the turn is replaced. A session that ends without it is
  a success, so the tool is for failure only; the tool description and the platform prompt tell
  the model to recover first and never to use it in place of `archmax_wait`, `archmax_reset` or a
  human state. Forbid it with `tools.forbid_always: [archmax_raise]` (or a state's
  `tools.forbid`). A child session that raises fails its caller's delegation call with the kind
  `raised`, naming the code and reason. The CLI reports `✖ failed` with the code and exits 1;
  cases gain the structural `raised` assertion, and `succeeded: true` fails on a raise.
  **For hosts:** `Outcome.kind` and `WorkflowStatus` gain `failed`, which is **finished**; a switch
  over either that must be exhaustive needs the new member, and code that read "not `rejected`"
  as success must now check for `failed` too. Every finished outcome the agent ended carries
  `exit` (`SessionExit`): `{ success: true }` when completed, `{ success: false, code, reason }`
  when failed; `SessionSummary` carries the same record for a failed session, and the `raised`
  event (`state`, `code`, `reason`, `callId`) precedes the closing `state-leave`. A workspace that
  overrides the platform prompt (`.platform/system/GRAPH_STATE.md`) should add the new "When the
  work fails" section. See
  [ending a session as a failure](/guides/workflow-machine/#ending-a-session-as-a-failure),
  [how a session ended](/guides/sessions/#how-a-session-ended) and
  [`on_error`](/reference/machine-spec/#on_error).
- **A script lists only its state's tools.** In `archmax_eval` and `archmax_run`, `tools` used to
  list every tool the assembly registered, whatever the state allowed: `Object.keys(tools)` in a
  state with two tools printed all 120 of a connected MCP server's. The calls were governed, the
  names were not. `tools` now lists exactly the tools the model's own tool list carries in the
  state the script's calls are governed against, re-scoped at the start of every evaluation, so
  after an advance the same REPL lists the next state's tools. It stays one object, so a helper
  or a reference kept from an earlier call follows along. A tool the state does not offer is
  unlisted but still resolves by name, and calling it is refused with governance's reason, as
  before. Lifecycle hooks are unchanged: they run on runtime authority and list every tool.
  **For hosts and authors:** nothing to change; a script that enumerated `tools` now sees fewer
  names, and every call is decided as before. See
  [the code interpreter](/guides/code-interpreter/).

## 0.2.1 (unreleased)

- **A parked session's handoff works on providers that refuse tool history without tools.** The
  reply-only model call a park spends (the handoff into a human state or an `archmax_wait`, a
  decision routed into another human state, a delegated child's decision, a reply to a parked
  session) used to send an empty tool list beside a transcript full of tool calls, and every
  runtime note is one. Amazon Bedrock refuses that request (through LiteLLM:
  `Bedrock doesn't support tool calling without tools= param specified`), so every park failed
  there. The call is now handed the parked state's tool list, like any other call in that state.
  It still cannot act: the kernel's `tool.reply-only` rule refuses every tool call it makes, and a
  model that calls one instead of writing its message leaves the park without that message and
  without a second model call. **For hosts:** the reply-only request now carries tool
  definitions; the public API and the events are unchanged. See
  [a parked session can still talk](/guides/workflow-machine/#a-parked-session-can-still-talk).

## 0.2.0

- **A failing tool is answered to the model, not thrown out of the turn.** When a tool the agent
  calls throws (a dropped remote connection, a flaky API, a filesystem error), the call is
  answered with an error-status tool message carrying the error's message. The session stays in
  its state, the next model call reads the failure, and the answers to sibling calls of the same
  step are kept. A tool failure is not a turn failure and never routes through `on_error`.
  **Behaviour change for hosts:** a turn that used to reject from `agent.workflow.send` on a tool
  failure now continues. Read tool failures from the `tool-result` event, which still settles
  `error` with the message as its preview. Parks and cancelled runs propagate as before, and a
  script's `tools.*` call still throws to the script. See
  [tool governance](/guides/workflow-machine/#tool-governance) and
  [`on_error`](/reference/machine-spec/#on_error).
- **Typed trigger signatures.** A `requires`/`returns` entry may be `{ name, type?, description? }`
  beside the bare name, which stays valid and untyped. `type` is one of `string`, `integer`,
  `number`, `boolean`, `date`, `date-time`, `object` or `array`. The runtime holds a typed entry
  at the turn boundary, at `archmax_set_variables`, at completion and across a delegation, which
  gains the refusal kind `invalid-param` and the failure kind `invalid-return`. The delegation
  tool's schema carries each parameter's type and description, and an argument that is exactly one
  `${{…}}` reference keeps the referenced value's type. A trigger declaration may carry a
  caller-facing `description`, which leads the delegation tool's description and never reaches the
  session's own model. `@archmax-ai/harness/spec` (and the root) export `SIGNATURE_TYPES`,
  `normalizeSignature`, `signatureForTrigger`, `signatureJsonSchema` and `signatureValueIssues`, so
  a host builds MCP tool schemas, start forms and request validation from the rule the runtime
  enforces. Additive: every existing spec loads and behaves as before. **For hosts:** a spec that
  uses an object entry does not load on an earlier version, so upgrade every host that reads a
  workspace to this release before its specs use typed entries, and read signature lists through
  `normalizeSignature` rather than as `string[]`. See
  [typing a signature](/guides/triggers/#typing-a-signature),
  [the signature reference](/reference/machine-spec/#the-signature-requires-and-returns) and
  [building a host schema](/reference/public-api/#building-a-host-schema-from-a-signature).
- **No warning for a model the runtime places no cache marker for.** Assembly used to warn that
  "prompt caching is inactive" on every turn for any model that is not Claude or Bedrock Nova,
  including OpenAI, Gemini and OpenAI-compatible proxy aliases, which cache a stable prefix
  automatically. That warning is gone. The `prompt-shaping` event still names the strategy
  (`unsupported`), `cacheReadTokens` on `model-usage` events shows whether the provider caches,
  and the warning for a state whose model wants a different native caching mechanism stays. See
  [prompt caching](/guides/token-efficiency/#prompt-caching).
- **A rejected session fails the CLI command.** `archmax run`, `decide` and `deliver` used to print
  `✔ answer` and exit 0 for a session that ended rejected, such as a start refused for a missing
  input. They now print `✖ rejected` and the reason on stderr and exit 1, as the CLI reference
  always promised. `Outcome` and `DecideOutcome` gain `rejected`, the reason, so a host reads why
  without reaching into the checkpoint. See the [CLI reference](/reference/cli/#archmax-run).

## 0.1.0: first public release

The first release of `@archmax-ai/harness`: a governed layer over LangChain Deep Agents.

- **One `workflow.yaml` per workflow** is the enforced state machine: states, transitions,
  per-state `allow`/`forbid` governance for tools, skills and mounts, `before`/`after` hooks,
  budgets, error routing and triggers. See the [workflow machine guide](/guides/workflow-machine/)
  and the [machine spec reference](/reference/machine-spec/).
- **Human states and waits** park a session durably; `decide`, `reply` and `deliver` resume it.
  See [sessions](/guides/sessions/).
- **Hooks and the sandbox**: hook scripts, `archmax_eval` and `archmax_run` share one QuickJS
  sandbox with a governed tool bridge. See the [code interpreter guide](/guides/code-interpreter/).
- **Cases** (`archmax test`) and rubric grading, which grader states replaced in 0.8.0. See
  [testing](/guides/testing/) and [grader and code states](/guides/automated-states/).
- **Sub-workflows**, **skills** and **triggers**: see [sub-workflows](/guides/sub-workflows/),
  [skills](/guides/skills/) and [triggers](/guides/triggers/).
- **The `archmax` CLI** (`run`, `test`, `validate`, `sessions`, `decide`, `reply`, `deliver`). See
  the [CLI reference](/reference/cli/).
- **The library API**: `createAgent` and the `sandbox`, `testing`, `cli`, `spec` and `messages`
  subpaths. See the [public API reference](/reference/public-api/).
