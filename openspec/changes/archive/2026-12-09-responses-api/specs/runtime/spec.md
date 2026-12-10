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
the static prefix: it is the system message's second block, after the static one.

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

## REMOVED Requirements

### Requirement: Prompt caching

**Reason**: The runtime no longer places cache markers or chooses a caching mechanism. Caching is the endpoint's
(LiteLLM's `enable_anthropic_prompt_caching` for Claude), the provider's (OpenAI and Gemini cache prefixes
automatically) or the host model's (Deep Agents caches a `ChatAnthropic` or `ChatBedrockConverse` itself). The part
that is not caching, the system message's stable prefix, moves to "The system message keeps a stable prefix".

**Migration**: Behind LiteLLM, turn on `litellm_settings.enable_anthropic_prompt_caching: true` for Claude. Nothing to
change for OpenAI or Gemini models, or for a host's own `ChatAnthropic` / `ChatBedrockConverse`.

## ADDED Requirements

### Requirement: The system message keeps a stable prefix

The middleware SHALL write the system message as content blocks through the request's `systemMessage`: the static
prefix, then the volatile block. The static block and the disclosed tool order SHALL be byte-identical across a
session's model calls, so a provider or gateway that caches a stable prefix serves them from its cache. The runtime
SHALL write no cache marker (`cache_control` or any other) on the system message or on any message, and SHALL send each
message's content as the session keeps it, with one exception: a tool result whose content is text blocks only SHALL be
sent as its text (the blocks' texts joined by newlines), on the request only, so no API converter sends it as a
serialized block list. Assembly SHALL emit one `prompt-shaping` event naming the withheld built-in
tools, and no cache strategy.

#### Scenario: The static block is stable across calls

- **WHEN** a session makes two model calls in different states
- **THEN** both calls' static system blocks are byte-identical, and only the volatile block differs

#### Scenario: No marker on any model

- **WHEN** the model is `ChatOpenAI` serving a Claude model id through an OpenAI-compatible endpoint
- **THEN** no system block and no message of the request carries `cache_control`
- **AND** a tool result of text blocks only (`read_file`'s) is sent as its text, and the session keeps it as the tool
  wrote it

#### Scenario: The prompt-shaping event names no strategy

- **WHEN** a governed agent is assembled
- **THEN** its one `prompt-shaping` event carries the withheld built-in tools and no cache strategy
