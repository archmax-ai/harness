## ADDED Requirements

### Requirement: The system message keeps a static prefix block

The middleware SHALL write the system message as content blocks through the request's `systemMessage`: the static
prefix, then the volatile block. The static block and the disclosed tool order SHALL be byte-identical across a
session's model calls, so a provider or gateway that caches a stable prefix serves them from its cache. The runtime
SHALL send each message's content as the session keeps it, with two exceptions, both on the request only: a tool
result whose content is text blocks only SHALL be sent as its text (the blocks' texts joined by newlines), so no API
converter sends it as a serialized block list; and a call the runtime caches (requirement "Claude behind an
OpenAI-compatible endpoint is cached over chat completions") SHALL send its user and tool messages as content blocks.
Assembly SHALL emit one `prompt-shaping` event naming the withheld built-in tools, and no cache strategy.

#### Scenario: The static block is stable across calls

- **WHEN** a session makes two model calls in different states
- **THEN** both calls' static system blocks are byte-identical, and only the volatile block differs

#### Scenario: A model that is not Claude is sent the session's messages

- **WHEN** the model is `ChatOpenAI` serving `gpt-6-luna`
- **THEN** no system block and no message of the request carries `cache_control`
- **AND** a tool result of text blocks only (`read_file`'s) is sent as its text, and the session keeps it as the tool
  wrote it

#### Scenario: The prompt-shaping event names no strategy

- **WHEN** a governed agent is assembled
- **THEN** its one `prompt-shaping` event carries the withheld built-in tools and no cache strategy

### Requirement: Claude behind an OpenAI-compatible endpoint is cached over chat completions

On every model call whose model in force is a `ChatOpenAI`, or a client named after it, that serves a model id
containing `claude` or `anthropic` (any case) and does not call the Responses API, the runtime SHALL hand the model the
request with Anthropic's `cache_control` marker `{ type: "ephemeral", ttl: "5m" }` on: the system block that ends the
static part (the first block under governance, where the volatile block follows; the last block of a plain agent's
system message); the last non-empty text or `image_url` block of the call's last message; and the same block of the
message that opened the turn, when the request still carries it. User and tool messages SHALL be sent as content
blocks. The markers SHALL be placed on the request only, so the session keeps its messages unmarked and no call carries
more than three. The runtime SHALL mark nothing on a request that already carries a `cache_control` marker (a host's
middleware marked it), on a model that calls the Responses API (LangChain drops the marker there), on a model that is not
Claude, and on a `ChatAnthropic` or `ChatBedrockConverse`, which Deep Agents caches with LangChain's own middleware.
No option, workflow setting or environment variable turns it off.

#### Scenario: A governed session on Claude over chat completions

- **WHEN** a governed session on `ChatOpenAI` serving `claude-sonnet-x` over chat completions makes a turn of three
  model calls
- **THEN** every call carries `cache_control` on the first system block and not on the volatile block, on its last
  message and on the turn's opening message, and no more than three markers
- **AND** the session's stored messages carry none

#### Scenario: A plain agent marks its system message once

- **WHEN** an agent assembled with `workflow: false` on Claude over chat completions makes a model call
- **THEN** exactly one system block and the call's last message carry `cache_control`

#### Scenario: Claude on the Responses API is not marked

- **WHEN** the model serving `claude-sonnet-x` calls the Responses API
- **THEN** no system block and no message of the request carries `cache_control`, and a text-only tool result is sent
  as its text

#### Scenario: A host's markers win

- **WHEN** a host's middleware puts its own `cache_control` on a call's last message
- **THEN** that call carries the host's marker and no marker of the runtime's

## REMOVED Requirements

### Requirement: The system message keeps a stable prefix

**Reason**: It forbade every cache marker, and the runtime now marks Claude's calls over chat completions.
**Migration**: Replaced by "The system message keeps a static prefix block", which keeps its rules for the static and
volatile blocks, the text-only tool result and the `prompt-shaping` event, and by "Claude behind an OpenAI-compatible
endpoint is cached over chat completions".
