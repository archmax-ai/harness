## MODIFIED Requirements

### Requirement: Model configuration

When neither `model` nor `modelFactory` is given, assembly SHALL use `createChatModel()`: a `ChatOpenAI` pointed at any OpenAI-compatible endpoint, configured from `ARCHMAX_API_BASE_URL`, `ARCHMAX_API_KEY`, `ARCHMAX_MODEL`, and optional `ARCHMAX_TEMPERATURE`, `ARCHMAX_MAX_TOKENS`, `ARCHMAX_STREAMING` (default on, with `streamUsage`), `ARCHMAX_API_MODE` and `ARCHMAX_REASONING_EFFORT`. `.env` SHALL be loaded from the workspace root (`workspace.rootDir`, else the consumer's working directory), never from the package's install directory, and a variable already in the process environment SHALL win. `ARCHMAX_MODEL` SHALL be the default a spec may override, not the last word: `settings.model` and a state's `model` name the id a turn runs on, over the same endpoint and credentials.

`ARCHMAX_API_MODE` SHALL choose the API the model calls: `responses` (the default) or `chat`; any other value SHALL fail `loadEnv` naming the key and the accepted values. On `responses`, the model SHALL call the endpoint's Responses API, and each model call SHALL send back, as the input for every earlier assistant turn, the output items that turn's response returned, reasoning items included, unchanged, whether the response was streamed or not. On `chat`, the model SHALL call chat completions and SHALL send no reasoning back: no field of a response's reasoning is copied into a later request. `ARCHMAX_REASONING_EFFORT`, when set, SHALL be sent as the request's reasoning effort in either mode, whatever the model id; when it is set and the mode is `chat`, `ARCHMAX_MAX_TOKENS` SHALL be sent as `max_completion_tokens` and never as `max_tokens`, and assembly SHALL emit one `warning` saying that the model's reasoning is not kept between model calls on chat completions. The runtime SHALL NOT rewrite, translate or re-shape a provider's reasoning in either mode.

`modelFactory(role, env, requested?, declared?)` SHALL supply the model per role — `ModelRole = "agent" | "judge" | "grader"`: `agent` (the session's agent), `judge` (the case grader) and `grader` (a grader state's subagent); there SHALL be no `rubric` role — with `env` a thunk so a factory bringing its own credentials never loads `ARCHMAX_*`; an explicit `model` SHALL take precedence for the agent role. `requested` SHALL carry the model id the spec asks for — for the `grader` role the grader state's `model` else the spec's `settings.model`, and for the `agent` role the state's `model` else the spec's `settings.model` — so one seam resolves every model the runtime uses. `declared` SHALL carry that same declaration as a mapping: its `id`, and its `connection` and `reasoningEffort` where the spec names them; it SHALL be absent where `requested` is, and for the `judge` role. A factory that ignores either argument SHALL behave as though it were absent. The default factory SHALL apply the id over `ARCHMAX_MODEL` and a declared `reasoningEffort` over `ARCHMAX_REASONING_EFFORT`, keeping the configured endpoint, credentials and API mode. Assembly SHALL build one model per distinct declaration per role.

The default factory has one endpoint and resolves no connection. When a spec names a `connection` and the assembly has no `modelFactory` and no explicit `model`, assembly SHALL emit one `warning` per composition naming each such connection and where it is declared, and SHALL run the id on the configured endpoint.

A grader state's model SHALL be resolved once per composition, however many times the state runs (see `automated-states`): through `modelFactory("grader", env, requested)` when a factory is supplied; otherwise the env-configured model at the requested id, or the assembly's default agent model when neither the state nor the spec declares an id.

On `chat`, `createChatModel` SHALL read a response naming no role, or a role the chat-completions protocol does not define for another turn, as the assistant's, on both the streaming-delta and the whole-message conversion seams.

#### Scenario: Factory supplies every model

- **WHEN** `modelFactory` is supplied and no `ARCHMAX_*` variable is set
- **THEN** assembly succeeds, and the agent, case-grader and grader-state models all come from the factory

#### Scenario: The factory receives the declared connection

- **WHEN** `modelFactory` is supplied and the spec declares
  `settings: { model: { id: large-model, connection: reviews, reasoningEffort: high } }`
- **THEN** the factory is called for the `agent` role with `large-model` as `requested` and that
  mapping as `declared`

#### Scenario: A declared effort reaches the env-configured model

- **WHEN** no factory is supplied, `ARCHMAX_REASONING_EFFORT=low`, and a state declares
  `model: { id: large-model, reasoningEffort: high }`
- **THEN** that state's calls request `large-model` with the effort `high`, and every other state's
  calls the effort `low`

#### Scenario: A connection nothing can resolve is reported

- **WHEN** no factory and no explicit `model` is supplied and the spec names the connection `reviews`
- **THEN** assembly succeeds, emits one `warning` naming `reviews` and the position declaring it,
  and runs the id on the configured endpoint

#### Scenario: The Responses API is the default

- **WHEN** `ARCHMAX_API_MODE` is unset
- **THEN** the env-configured model calls the endpoint's Responses API

#### Scenario: Reasoning is sent back on the Responses API

- **WHEN** a turn's first model call on the Responses API returns a reasoning item and a tool call, and the turn makes a second model call
- **THEN** the second call's input carries that reasoning item exactly as the first response returned it, streamed or not

#### Scenario: Chat mode sends no reasoning back

- **WHEN** `ARCHMAX_API_MODE=chat` and a response carries `reasoning_content`
- **THEN** the next request's assistant turn carries no `reasoning_content`

#### Scenario: Reasoning requested on chat mode is warned about

- **WHEN** `ARCHMAX_API_MODE=chat` and `ARCHMAX_REASONING_EFFORT=high`
- **THEN** the request carries the reasoning effort, and assembly emits one `warning` saying the reasoning is not kept between model calls

#### Scenario: Reasoning effort reaches a model id the provider library does not know

- **WHEN** `ARCHMAX_MODEL=openai/gpt-5` and `ARCHMAX_REASONING_EFFORT=high`, in either mode
- **THEN** the request carries the reasoning effort, and on `chat` with `ARCHMAX_MAX_TOKENS=500` it carries `max_completion_tokens: 500` and no `max_tokens`

#### Scenario: An unknown API mode fails loading

- **WHEN** `ARCHMAX_API_MODE=completions`
- **THEN** `loadEnv` throws naming `ARCHMAX_API_MODE` and the values `responses` and `chat`

#### Scenario: A grader state's model id reaches the factory

- **WHEN** a grader state, which replaces a rubric, declares `model: some-model-id`
- **THEN** the factory is called for the `grader` role with that id as `requested`, and never for
  a `rubric` role, which no longer exists

#### Scenario: A grader state's model is resolved once

- **WHEN** a grader state declaring `model: some-model-id` runs three times in one session
- **THEN** the factory was called for the `grader` role with that id once for the composition,
  and every run used the model it returned

#### Scenario: A grader state inherits the spec's model id

- **WHEN** the spec declares `settings: { model: some-model-id }` and a grader state declares no
  `model`
- **THEN** the factory is called for the `grader` role with `some-model-id` as `requested`

#### Scenario: A state's model id reaches the factory

- **WHEN** the state in force declares `model: some-model-id`
- **THEN** the factory is called for the `agent` role with that id as `requested`

#### Scenario: The default path applies the requested id

- **WHEN** a grader state declares a `model` and no `modelFactory` is supplied
- **THEN** the grader runs on that id against the configured endpoint, credentials and API mode, and no other role's model changes

#### Scenario: A grader with no declared id runs on the default model

- **WHEN** neither a grader state nor the spec declares a `model` and no `modelFactory` is supplied
- **THEN** the grader runs on the assembly's default agent model

#### Scenario: A factory may ignore the request

- **WHEN** a factory taking only `(role, env)` is supplied and a grader state declares a `model`
- **THEN** the factory's model is used and the unhonoured request raises no error

#### Scenario: Real environment wins

- **WHEN** `ARCHMAX_MODEL` is set in the process environment and `.env` names another
- **THEN** the process value is used

### Requirement: The model a turn runs on follows the state in force

A governed assembly SHALL resolve the model per model call from the machine position the call is
made in: the state's `model`, else the spec's `settings.model`, else the assembly's default
agent model. Resolution SHALL go through the one seam every other model uses —
`modelFactory("agent", env, requested, declared)` when a factory is supplied, otherwise the
env-configured model with the declaration applied — and SHALL build **one model per distinct
declaration per assembly**, memoized, so a workflow naming two models builds two however many
turns run, and one id on two connections is two models.
A factory that ignores `requested` SHALL behave as though the spec named nothing, raising no
error.

The swap SHALL happen in the workflow middleware's model-call wrapper, where the state in force
is already known, and SHALL therefore apply to that state's agent turns and to a park's
reply-only handoff turn, and to nothing else. An automated state makes no model call of the
session's agent, so the swap resolves no model for it: a grader state's model is resolved under
the `grader` role (see "Model configuration"), and the case grader keeps its own model
resolution. A sub-workflow SHALL resolve the ids its **own** spec declares, inheriting neither
the caller's `settings.model` nor the caller's state model.

Naming a model SHALL change nothing else about a turn: the same tool surface, the same prompt
layers, the same governance verdicts, the same events. Usage and cost SHALL continue to be
reported per call against the model that answered, so a workflow mixing models reports each
against its own pricing entry.

#### Scenario: Each state's call carries its own model

- **WHEN** a governed session advances from a state declaring `model: small-model` to one
  declaring `model: large-model`
- **THEN** the first state's model calls are made with `small-model` and the second's with
  `large-model`, with one model built per id

#### Scenario: The factory is asked for the id in force

- **WHEN** `modelFactory` is supplied and the state in force declares `model: small-model`
- **THEN** the factory is called for the `agent` role with `small-model` as `requested`, and its
  result is reused for every later call in a state resolving to that id

#### Scenario: A sub-workflow resolves its own ids

- **WHEN** a workflow declaring `settings: { model: small-model }` dispatches
  `archmax_workflow_<slug>` to a child whose spec declares no model
- **THEN** the child's turns run on the assembly's default agent model, not on `small-model`

#### Scenario: A reply-only turn follows the parked state

- **WHEN** a session parked at a human state declaring `model: small-model` is replied to
- **THEN** the handoff turn's single model call is made with `small-model`

#### Scenario: A grader keeps its own model

- **WHEN** a workflow declaring `settings: { model: small-model }` advances from an agent state
  into a grader state declaring `model: large-model`
- **THEN** the grader's model calls are made with `large-model`, resolved under the `grader`
  role, and the agent's calls keep `small-model`

### Requirement: Pricing options

The **model id** in force for a state SHALL be resolved once per composition and from the model the assembly will actually run, so it is available however that model was chosen — an id the spec declares, the environment's configured id, an explicit `model` instance, or one a `modelFactory` returned — and a model exposing no id SHALL resolve to none rather than failing assembly. `pricing` (USD per 1M tokens keyed by model id, `default` for any) SHALL fall back to `ARCHMAX_PRICE_INPUT` / `ARCHMAX_PRICE_OUTPUT` / `ARCHMAX_PRICE_CACHE_READ` / `ARCHMAX_PRICE_CACHE_WRITE`; a table keyed by real model ids SHALL price calls whether or not the endpoint echoes an id back, and without pricing, cost SHALL be omitted, never reported as zero. `pricing` MAY instead be a function: assembly SHALL call it with the declaration in force for a state (`id`, and `connection` and `reasoningEffort` where declared), or with nothing for the assembly's own model, and SHALL price that state's calls by the table it returns, and by none when it returns nothing. A call made around a state's own, such as a summary, SHALL be priced as the workflow's own model. `pricing` SHALL NOT change which tools are permitted or which states exist.

#### Scenario: Pricing configured

- **WHEN** `pricing` is supplied for the configured model
- **THEN** `costUsd` appears on usage events, in `metadata.json` and on the session summary

#### Scenario: A table keyed by the configured id needs no echo

- **WHEN** `pricing` carries an entry keyed by the id the environment configures, no `default` entry, and the endpoint returns usage without naming a model
- **THEN** `costUsd` is computed from that entry rather than omitted

#### Scenario: Per-model pricing

- **WHEN** a workflow runs two states on two ids and `pricing` carries an entry for each
- **THEN** each call's `costUsd` is computed from the entry for the model that answered

#### Scenario: Per-state pricing without an echoed id

- **WHEN** a workflow runs two states on two declared ids, `pricing` carries an entry for each, and neither response names a model
- **THEN** each state's calls are priced from the entry for the id that state was assembled to run

#### Scenario: One id on two connections

- **WHEN** two states declare the same id on two connections and `pricing` is a function returning a
  different table for each
- **THEN** each state's calls, a grader's included, are priced from its own connection's table
