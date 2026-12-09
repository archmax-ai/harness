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
