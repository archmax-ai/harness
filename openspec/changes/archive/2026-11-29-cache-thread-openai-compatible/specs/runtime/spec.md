## MODIFIED Requirements

### Requirement: The volatile "Current state" block

On every model call the middleware SHALL append a block headed `## Current state: <slug>` stating
that it overrides any state movement recorded earlier in the transcript, followed by the state's
`instructions`, the skills section rendered from the state's enabled set (no heading when none), the
mounts section rendered from the state's enabled governed mounts — each as the agent addresses it,
alphabetically, read-only or read/write as this state's grant leaves it, with no heading when the
state enables none — the
names (never values) of the variables set, and any enforced argument constraints. When the position
is a terminal state other than the entry state and the turn arrived there in place, the block SHALL
tell the model to call `archmax_reset` before answering a follow-up. The block SHALL never be part of
the static prefix: it follows the static block's breakpoint, so a change to it leaves the tools and
the static prefix cached, while the session's messages after it are written to the cache again.

#### Scenario: Follow-up in a terminal state is redirected

- **WHEN** a new turn opens on a session sitting in a terminal state that is not its entry state
- **THEN** the volatile block directs the model to `archmax_reset` before answering

#### Scenario: The state's mounts are disclosed where it stands

- **WHEN** state `triage` enables the governed mount `catalogs/eu` and state `intake` enables none
- **THEN** the block in `triage` names `catalogs/eu/` as readable, and the block in `intake` carries
  no mounts section

#### Scenario: The disclosed posture is this state's, not the table's

- **WHEN** the table mounts `shared` writable and state `review` enables it as
  `{ mount: shared, access: read }`
- **THEN** the block in `review` names `shared/` read-only, while a state enabling it plainly
  names it read/write

### Requirement: Prompt caching

The middleware SHALL write the system message as content blocks — the static prefix, then the
volatile block — through the request's `systemMessage`. The strategy SHALL follow the model: a native
Anthropic model uses LangChain's Anthropic caching middleware; a Bedrock Converse Claude or Nova
model uses LangChain's Bedrock caching middleware; a Claude model over an OpenAI-compatible endpoint
gets `cache_control: { type: "ephemeral", ttl }` on the static block and none on the volatile block,
and the same marker on two messages; any other model gets no marker and no `warning`, because the
providers that serve it — OpenAI, Gemini and OpenAI-compatible proxies — cache a stable prefix
automatically, which the byte-identical static block already serves. A call's strategy SHALL be
that of the model in force for its state.

On a Claude model over an OpenAI-compatible endpoint, the two marked messages SHALL be the request's
last message and the human message that opened the turn: the last human message of the session's
messages, found in the request by its id, and left out when the request does not carry it. On a
turn's first call they are one message, marked once. Each marker SHALL go on the message's last
non-empty text block or `image_url` block, and a message with neither SHALL stay unmarked. Every
user and tool message SHALL be sent as content blocks, a string as one text block, marked or not.
The markers SHALL be placed after the image reads add their messages and on the request only: the
session's messages, its checkpoint and its events SHALL carry none, so a call carries at most three
breakpoints. Precedence SHALL
be the `promptCache` option, then `settings.prompt_cache`, then
`ARCHMAX_PROMPT_CACHE`/`ARCHMAX_PROMPT_CACHE_TTL`, then the default (enabled, `5m`; `1h` accepted).
The static block and the disclosed tool order SHALL be byte-identical across a session's model
calls. Assembly SHALL emit one `prompt-shaping` event naming the cache strategy and the withheld
built-in tools.

For a `ChatAnthropic` and a `ChatBedrockConverse` model, `createDeepAgent` installs LangChain's
caching middleware itself, whatever the configuration. With caching enabled, the runtime's
same-named middleware SHALL replace Deep Agents', so the configured lifetime holds; with caching
disabled, Deep Agents' remains, and the model SHALL still be cached with a five-minute lifetime. On a
`ChatAnthropic` model, Deep Agents' own breakpoint middleware SHALL mark the last system block — the
volatile block — on every call, enabled or not.

#### Scenario: Claude over an OpenAI-compatible endpoint

- **WHEN** the model id names Claude and the client is `ChatOpenAI`
- **THEN** the static system block carries `cache_control` and the volatile block does not
- **AND** the call's last message and the message that opened the turn carry it, and no other
  message does

#### Scenario: Each call reads what the call before it sent

- **WHEN** a turn's second model call on Claude over an OpenAI-compatible endpoint follows a tool
  result
- **THEN** its messages up to the first call's last message are sent as the first call sent them,
  apart from the markers, and the tool result, sent as a text block, carries the marker

#### Scenario: The session keeps its messages unmarked

- **WHEN** a session runs two turns of tool calls on Claude over an OpenAI-compatible endpoint
- **THEN** no message of its transcript carries `cache_control`, and each tool result is kept as
  the tool wrote it

#### Scenario: A model with no marker mechanism is not warned about

- **WHEN** the model is `ChatOpenAI` serving `gpt-5` with prompt caching enabled
- **THEN** no system block and no message carries `cache_control`
- **AND** assembly emits no `warning` about prompt caching
- **AND** the `prompt-shaping` event names the `unsupported` strategy

#### Scenario: Deep Agents marks a ChatAnthropic agent's volatile block

- **WHEN** a governed agent runs on `ChatAnthropic` with `promptCache: { enabled: true, ttl: "1h" }`
- **THEN** the static block is unmarked, the volatile block carries `{ type: "ephemeral" }`, and the
  `cache_control` model setting carries `ttl: "1h"`

#### Scenario: Turning caching off leaves Deep Agents' caching on

- **WHEN** a governed agent runs on `ChatAnthropic` or `ChatBedrockConverse` with
  `promptCache: { enabled: false }`
- **THEN** the `cache_control` model setting is still `{ type: "ephemeral", ttl: "5m" }`
