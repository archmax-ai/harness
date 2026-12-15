## Context

Deep Agents installs LangChain's `anthropicPromptCachingMiddleware` for a `ChatAnthropic` and
`bedrockPromptCachingMiddleware` for a `ChatBedrockConverse`. The env-configured model is a
`ChatOpenAI`, for which LangChain has no caching middleware. What the wire allows, from
`@langchain/openai` 1.8.8 and LiteLLM 1.113.5:

- **Chat completions.** `ChatOpenAI` sends a content block's `cache_control` on unchanged. LiteLLM
  passes it to every Claude provider (`anthropic/`, `bedrock/`, `vertex_ai/`), OpenRouter honours
  it, and it was the mechanism of harness 2.4.3 to 2.6.
- **Responses API.** LangChain's converter drops `cache_control` from every input block and sends
  a tool result of blocks as their JSON. OpenAI's own `prompt_cache_breakpoint` survives LangChain,
  but LiteLLM's Responses bridge drops it from text parts, and LiteLLM refuses it on a Claude tool
  result. Neither marker reaches Claude there.
- **Top-level `cache_control`** (what `ChatAnthropic` sends for LangChain's Anthropic middleware):
  LiteLLM passes it to `anthropic/` only; its Bedrock Converse path has no such field.

## Goals / Non-Goals

**Goals:** Claude behind an OpenAI-compatible endpoint is cached on chat completions with nothing
to configure; reuse LangChain's mechanisms and Deep Agents' wiring rather than add another.

**Non-Goals:** a setting to turn caching off or change its lifetime; markers on the Responses API;
changing how Deep Agents caches native clients.

## Decisions

1. **Block-level `cache_control`, built with LangChain's `createMiddleware`.** It is the one marker
   every gateway in use passes to Claude. The middleware mirrors LangChain's Bedrock middleware:
   after the static system prompt and on the last message; plus the message that opened the turn,
   a read point at the same position on every call of the turn (where a gateway drops a marker on a
   tool result). Three markers, within Anthropic's four. Five minutes, LangChain's default.
   - *Alternative:* `prompt_cache_breakpoint`. Rejected: refused on Claude tool results by LiteLLM,
     dropped by its Responses bridge.
   - *Alternative:* top-level `cache_control` through `modelKwargs`. Rejected: LiteLLM's Bedrock
     path does not take it.
2. **Decided per call from `request.model`.** A state's own model is switched in by the governance
   middleware, which runs outside this one, so the model in force is the one tested.
3. **Innermost, after the host's middleware; a marked request is left alone.** The markers land on
   the request as sent, and a host that marks its own requests (the archmax platform's design
   agent) keeps them, so the four-marker limit is never passed.
4. **Static block.** Under governance the first block is the static prefix and the volatile block
   follows; a plain agent's system message does not change, so its last block is marked.

## Risks / Trade-offs

- **[Client markers switch LiteLLM's `enable_anthropic_prompt_caching` off]** It stands down for a
  request that already carries markers. The harness's mark the same points and more. Accepted.
- **[Messages as blocks]** User and tool messages go to Claude as content blocks over chat
  completions, as in 2.6. Chat completions takes either form.
- **[Responses API]** Claude there is cached only by the endpoint. Documented; a test pins
  LangChain's converter so an upgrade that carries the markers is noticed.
