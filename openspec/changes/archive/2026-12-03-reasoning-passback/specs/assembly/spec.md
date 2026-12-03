## MODIFIED Requirements

### Requirement: Model configuration

When neither `model` nor `modelFactory` is given, assembly SHALL use `createChatModel()`: a `ChatOpenAI` pointed at any OpenAI-compatible endpoint, configured from `ARCHMAX_API_BASE_URL`, `ARCHMAX_API_KEY`, `ARCHMAX_MODEL`, and optional `ARCHMAX_TEMPERATURE`, `ARCHMAX_MAX_TOKENS`, `ARCHMAX_STREAMING` (default on, with `streamUsage`). `.env` SHALL be loaded from the workspace root (`workspace.rootDir`, else the consumer's working directory), never from the package's install directory, and a variable already in the process environment SHALL win. `ARCHMAX_MODEL` SHALL be the default a spec may override, not the last word: `settings.model` and a state's `model` name the id a turn runs on, over the same endpoint and credentials.

`modelFactory(role, env, requested?)` SHALL supply the model per role — `ModelRole = "agent" | "judge" | "grader"`: `agent` (the session's agent), `judge` (the case grader) and `grader` (a grader state's subagent); there SHALL be no `rubric` role — with `env` a thunk so a factory bringing its own credentials never loads `ARCHMAX_*`; an explicit `model` SHALL take precedence for the agent role. `requested` SHALL carry the model id the spec asks for — for the `grader` role the grader state's `model` else the spec's `settings.model`, and for the `agent` role the state's `model` else the spec's `settings.model` — so one seam resolves every model the runtime uses; a factory that ignores the argument SHALL behave as though it were absent. `createChatModel` SHALL apply a `requested` id over `ARCHMAX_MODEL`, keeping the configured endpoint and credentials, and SHALL build one model per distinct id per assembly.

A grader state's model SHALL be resolved once per composition, however many times the state runs (see `automated-states`): through `modelFactory("grader", env, requested)` when a factory is supplied; otherwise the env-configured model at the requested id, or the assembly's default agent model when neither the state nor the spec declares an id.

`createChatModel` SHALL read a response naming no role, or a role the chat-completions protocol does not define for another turn, as the assistant's, on both the streaming-delta and the whole-message conversion seams.

`createChatModel` SHALL keep the model's reasoning from every response and send it back. It SHALL
keep, on the assistant message, `reasoning_content`, `reasoning_details` (top-level, or nested under
`provider_specific_fields`) and `thinking_blocks`, whether the response is streamed or not, and a
streamed response's reasoning SHALL be assembled into the value the same response would carry
unstreamed: no field repeated across deltas doubled, no item split in two. On every request it
SHALL send each of the three fields top-level on the assistant turn that received it, unchanged.
Once any assistant turn in a request carries a field, every assistant turn SHALL carry it, with an
empty value (`""` for `reasoning_content`, `[]` for the other two) on a turn without reasoning: a
runtime note, or a model turn that spent none. The three fields SHALL be decided independently.
When the request's assistant turns cannot be paired one-to-one with the session's assistant
messages, no reasoning SHALL be attached rather than any attached to the wrong turn. A request with
no reasoning anywhere SHALL go out unchanged. There SHALL be no option to turn this off.

#### Scenario: Factory supplies every model

- **WHEN** `modelFactory` is supplied and no `ARCHMAX_*` variable is set
- **THEN** assembly succeeds, and the agent, case-grader and grader-state models all come from the factory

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
- **THEN** the grader runs on that id against the configured endpoint and credentials, and no other role's model changes

#### Scenario: A grader with no declared id runs on the default model

- **WHEN** neither a grader state nor the spec declares a `model` and no `modelFactory` is supplied
- **THEN** the grader runs on the assembly's default agent model

#### Scenario: A factory may ignore the request

- **WHEN** a factory taking only `(role, env)` is supplied and a grader state declares a `model`
- **THEN** the factory's model is used and the unhonoured request raises no error

#### Scenario: Real environment wins

- **WHEN** `ARCHMAX_MODEL` is set in the process environment and `.env` names another
- **THEN** the process value is used

#### Scenario: OpenRouter reasoning reaches the model again

- **WHEN** a response carries `provider_specific_fields.reasoning_details` and the turn's next model
  call follows a tool result
- **THEN** that call's request carries the same `reasoning_details` top-level on the assistant turn,
  byte for byte

#### Scenario: Bedrock thinking blocks are sent back

- **WHEN** a response carries `thinking_blocks` with a `redacted_thinking` block
- **THEN** the next request carries the same `thinking_blocks` on that assistant turn, byte for byte

#### Scenario: A streamed response keeps its reasoning whole

- **WHEN** a streamed response delivers a `reasoning_details` item across several deltas, each
  repeating the item's `format` and `index`
- **THEN** the assistant message holds one item, its `format` once and its text assembled in order,
  and the next request sends that item

#### Scenario: Turns without reasoning carry an empty value

- **WHEN** a request holds an assistant turn with `reasoning_details`, a later model turn without
  any, and a runtime note
- **THEN** the turn without reasoning and the note each carry `reasoning_details: []`, and neither
  carries `thinking_blocks`, which no turn in the request has

#### Scenario: Unpaired assistant turns get no reasoning

- **WHEN** the request's assistant turns outnumber the session's assistant messages
- **THEN** no assistant turn in the request carries any of the three fields

#### Scenario: A request without reasoning is unchanged

- **WHEN** no assistant message in the session carries reasoning
- **THEN** the request carries none of the three fields
