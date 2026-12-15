## Why

2.7.0 took prompt caching out of the harness and left it to the endpoint. That leaves Claude
behind an OpenAI-compatible endpoint uncached wherever the endpoint does not inject markers of
its own: OpenRouter, a LiteLLM proxy without `enable_anthropic_prompt_caching`, and every host
that calls chat completions. A host such as the archmax platform reaches Claude that way, and
every model call then pays the full input rate for the tools, the system prompt and the
session's transcript. Caching should always be possible and used, with nothing to configure.

## What Changes

- A runtime middleware caches Claude behind an OpenAI-compatible endpoint over chat completions:
  each model call carries Anthropic's `cache_control` (5-minute lifetime) on the system block that
  ends its static part, on the call's last message and on the message that opened the turn, the
  points LangChain's Bedrock caching middleware uses plus the turn's opening message.
- User and tool messages go to such a model as content blocks, so a message is sent the same way
  whether a call marks it or not.
- A request the host's middleware already marked, a model on the Responses API (LangChain drops
  `cache_control` there), a model that is not Claude, and `ChatAnthropic` / `ChatBedrockConverse`
  (cached by Deep Agents' own LangChain middleware) are left as they are.
- No option and no setting: `promptCache`, `settings.prompt_cache` and `ARCHMAX_PROMPT_CACHE*`
  stay removed.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime`: the system message requirement no longer forbids cache markers, and a new
  requirement specifies when and where the runtime places them.

## Impact

- `src/workflow/prompt-cache.ts` (new), `src/assembly/compose.ts`, `src/assembly/plain.ts`.
- Tests: `src/workflow/prompt-cache.test.ts`, `src/behaviour/prompt-caching.test.ts`,
  `src/assembly/assembly.test.ts`.
- Docs: token-efficiency guide, configuration reference (Behind LiteLLM), public API, changelog,
  README, the authoring skill's backend integration reference.
- Minor release (2.9.0). Not breaking: a host that marks its own requests keeps its markers.
