## MODIFIED Requirements

### Requirement: `createAgent` mirrors `createDeepAgent`

`createAgent(params)` SHALL accept Deep Agents' own parameters under Deep Agents' names and meanings — `model`, `tools`, `systemPrompt`, `middleware`, `backend`, `skills`, `checkpointer`, `store`, `interruptOn`, `name`, `description` — so a `createDeepAgent` call ports by changing only the import, with one recorded exception. the harness's concerns SHALL be additive options that rename or reshape no shared concept: `workflow`, `workspace` (`rootDir`, `mounts`, `sessionStore`), `authoring`, `trigger`, `variables`, `sessionPath`, `modelFactory`, `essentialTools`, `policyRules`, `sandboxRuntime`, `onEvent`, `pricing`, `clock`. There SHALL be no `promptCache` option: prompt caching is the endpoint's, the provider's or the host's model's concern, never the runtime's. `store`, `interruptOn` and `name` SHALL reach `createDeepAgent` untouched on both the governed and the plain composition, and `middleware` SHALL be honoured on both — appended after the runtime's own middleware — so `toolMocks` reports the host's tool-mock middleware on a plain agent too.

`subagents` SHALL NOT be a parameter. It is the one deliberate deviation from parity: an agent-facing subagent is not a concept the archmax harness offers, because each need it served has a governed construct — grading is a **grader state** on the graph (see `automated-states`), and delegating work to another reasoning context is a **sub-workflow**. Assembly SHALL register no subagent of its own with `createDeepAgent`, on either composition: a grader state's subagent is built by the runtime for each run of that state and is never registered. `createDeepAgent` builds its general-purpose subagent on every composition and takes no parameter
that leaves it out: a governed agent SHALL NOT be offered `task` in any state (see `governance`),
and a plain agent SHALL be offered `task` with the general-purpose subagent alone, as a plain
Deep Agent is.

#### Scenario: A Deep Agents call ports unchanged

- **WHEN** a consumer calls `createAgent({ model, tools, systemPrompt, backend })` with arguments previously passed to `createDeepAgent`
- **THEN** an agent is assembled with the same meaning for every one of those options

#### Scenario: The one deviation is a type error

- **WHEN** a consumer passes `subagents`
- **THEN** it is a type error, and the documented parity list records the parameter as removed with grader states and sub-workflows as its replacements

#### Scenario: There is no prompt-cache option

- **WHEN** a consumer passes `promptCache`
- **THEN** it is a type error

#### Scenario: A plain agent is offered task

- **WHEN** an agent assembled with `workflow: false` makes a model call
- **THEN** the call offers `task`, whose description names the general-purpose subagent and no other

#### Scenario: Governance is one added option

- **WHEN** the same call adds `workflow: "order-lookup"`
- **THEN** the assembled agent is governed by that machine and no other option changes meaning

#### Scenario: Grader states register no subagent

- **WHEN** a governed agent is assembled for a workflow declaring a grader state
- **THEN** `createDeepAgent` is handed no subagent, so the general-purpose subagent it builds
  itself is the only one, and no state's model call offers `task`

### Requirement: Model configuration

When neither `model` nor `modelFactory` is given, assembly SHALL use `createChatModel()`: a `ChatOpenAI` pointed at any OpenAI-compatible endpoint, configured from `ARCHMAX_API_BASE_URL`, `ARCHMAX_API_KEY`, `ARCHMAX_MODEL`, and optional `ARCHMAX_TEMPERATURE`, `ARCHMAX_MAX_TOKENS`, `ARCHMAX_STREAMING` (default on, with `streamUsage`), `ARCHMAX_API_MODE` and `ARCHMAX_REASONING_EFFORT`. `.env` SHALL be loaded from the workspace root (`workspace.rootDir`, else the consumer's working directory), never from the package's install directory, and a variable already in the process environment SHALL win. `ARCHMAX_MODEL` SHALL be the default a spec may override, not the last word: `settings.model` and a state's `model` name the id a turn runs on, over the same endpoint and credentials.

`ARCHMAX_API_MODE` SHALL choose the API the model calls: `responses` (the default) or `chat`; any other value SHALL fail `loadEnv` naming the key and the accepted values. On `responses`, the model SHALL call the endpoint's Responses API, and each model call SHALL send back, as the input for every earlier assistant turn, the output items that turn's response returned, reasoning items included, unchanged, whether the response was streamed or not. On `chat`, the model SHALL call chat completions and SHALL send no reasoning back: no field of a response's reasoning is copied into a later request. `ARCHMAX_REASONING_EFFORT`, when set, SHALL be sent as the request's reasoning effort in either mode; when it is set and the mode is `chat`, assembly SHALL emit one `warning` saying that the model's reasoning is not kept between model calls on chat completions. The runtime SHALL NOT rewrite, translate or re-shape a provider's reasoning in either mode.

`modelFactory(role, env, requested?)` SHALL supply the model per role — `ModelRole = "agent" | "judge" | "grader"`: `agent` (the session's agent), `judge` (the case grader) and `grader` (a grader state's subagent); there SHALL be no `rubric` role — with `env` a thunk so a factory bringing its own credentials never loads `ARCHMAX_*`; an explicit `model` SHALL take precedence for the agent role. `requested` SHALL carry the model id the spec asks for — for the `grader` role the grader state's `model` else the spec's `settings.model`, and for the `agent` role the state's `model` else the spec's `settings.model` — so one seam resolves every model the runtime uses; a factory that ignores the argument SHALL behave as though it were absent. `createChatModel` SHALL apply a `requested` id over `ARCHMAX_MODEL`, keeping the configured endpoint, credentials, API mode and reasoning effort, and SHALL build one model per distinct id per assembly.

A grader state's model SHALL be resolved once per composition, however many times the state runs (see `automated-states`): through `modelFactory("grader", env, requested)` when a factory is supplied; otherwise the env-configured model at the requested id, or the assembly's default agent model when neither the state nor the spec declares an id.

On `chat`, `createChatModel` SHALL read a response naming no role, or a role the chat-completions protocol does not define for another turn, as the assistant's, on both the streaming-delta and the whole-message conversion seams.

#### Scenario: Factory supplies every model

- **WHEN** `modelFactory` is supplied and no `ARCHMAX_*` variable is set
- **THEN** assembly succeeds, and the agent, case-grader and grader-state models all come from the factory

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

## REMOVED Requirements

### Requirement: Prompt cache and pricing options

**Reason**: Prompt caching leaves the runtime: Claude behind LiteLLM is cached by the proxy
(`enable_anthropic_prompt_caching`), a host's `ChatAnthropic` or `ChatBedrockConverse` by Deep Agents, OpenAI and Gemini
automatically. The pricing half of this requirement moves, unchanged, to "Pricing options".

**Migration**: Remove `promptCache` from `createAgent` calls and `ARCHMAX_PROMPT_CACHE` / `ARCHMAX_PROMPT_CACHE_TTL`
from the environment. Behind LiteLLM, set `litellm_settings.enable_anthropic_prompt_caching: true` (and
`anthropic_prompt_caching_ttl: "1h"` for the long lifetime), or `cache_control_injection_points` on a Claude deployment
the flag does not cover (it covers `anthropic/`, `bedrock/`, `vertex_ai/` and `azure_ai/`; not `openrouter/`).

## ADDED Requirements

### Requirement: Pricing options

The **model id** in force for a state SHALL be resolved once per composition and from the model the assembly will actually run, so it is available however that model was chosen — an id the spec declares, the environment's configured id, an explicit `model` instance, or one a `modelFactory` returned — and a model exposing no id SHALL resolve to none rather than failing assembly. `pricing` (USD per 1M tokens keyed by model id, `default` for any) SHALL fall back to `ARCHMAX_PRICE_INPUT` / `ARCHMAX_PRICE_OUTPUT` / `ARCHMAX_PRICE_CACHE_READ` / `ARCHMAX_PRICE_CACHE_WRITE`; a table keyed by real model ids SHALL price calls whether or not the endpoint echoes an id back, and without pricing, cost SHALL be omitted, never reported as zero. `pricing` SHALL NOT change which tools are permitted or which states exist.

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
