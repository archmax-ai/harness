## Context

See proposal.md for why. What the design rests on, from the installed `@langchain/openai` 1.8.7 and LiteLLM v1.113.0
source (the docs leave these out):

- **LangChain, Responses API.** `ChatOpenAI({ useResponsesApi: true })` keeps a response's output items on the message
  (`response_metadata.output`), streamed (from `response.completed`) or not. On the next call it sends them back
  unchanged as that assistant turn's input (`converters/responses.js`). Reasoning items go back with their `id` and
  `encrypted_content`. Usage maps `input_tokens_details.cached_tokens` / `cache_write_tokens` to
  `usage_metadata.input_token_details.cache_read` / `cache_creation`, which `extractUsage` already reads first.
- **LiteLLM, Claude on `/v1/responses`.** Anthropic and Bedrock have no native Responses config, so the request goes
  through the chat bridge (`responses/litellm_completion_transformation`), which calls `litellm.acompletion`.
  - Claude's signed and redacted thinking blocks come back as one `reasoning` item. Its `encrypted_content` is the
    blocks as JSON, and its `id` is an `rs_<uuid>` the bridge creates. This happens on every response; no `include`
    or `store` setting is needed.
  - On input the bridge decodes them back into thinking blocks (`_reasoning_input_items`).
  - `previous_response_id` would need the proxy's database and spend-log prompt storage. Not used.
- **LiteLLM, Claude caching.** `enable_anthropic_prompt_caching` seeds two injection points inside
  `litellm.completion` / `acompletion`: the system message's last block and the last message. Because the bridge calls
  `acompletion`, this applies on `/v1/responses` and on chat completions alike. It stands down when the request already
  carries the client's own `cache_control`.
- **The runtime's markers break on Responses.** LangChain's Responses converter drops `cache_control` from input
  blocks, keeping only `prompt_cache_breakpoint`. It also sends a tool result whose content is a block list as
  `JSON.stringify(content)`. The runtime's `asBlocks` turns every tool result into such a list, so on Responses Claude
  would read each tool result as JSON.

## Goals / Non-Goals

**Goals:**

- The runtime holds no provider-specific reasoning or caching code; the env model is a configured `ChatOpenAI` and
  nothing more.
- A live suite that proves reasoning survives a tool loop, a state change and a park on real models, and that Claude
  caching works with the proxy flag.

**Non-Goals:**

- `previous_response_id` / server-side conversation state.
- Fixing a runtime note that is the last assistant turn before a call on Claude's fixed-budget thinking. That problem
  predates this change and is unaffected by it.
- Caching configuration of any kind in the harness, including for a host's own `ChatAnthropic` (Deep Agents already
  caches it).
- A fake Responses endpoint in the unit suite. The live suite is the test for reasoning and caching.

## Decisions

### 1. Responses API by default, chat completions behind `ARCHMAX_API_MODE=chat`

`createChatModel` passes `useResponsesApi: true` unless the mode is `chat`.

- *Alternative:* Responses only. Rejected: the docs promise "any OpenAI-compatible endpoint", and vLLM, Together or
  DeepSeek called directly serve no `/v1/responses`.
- *Alternative:* adding `ChatAnthropic` for Claude. Rejected: a second client, a new dependency and a second caching
  path, while LiteLLM already converts Claude on `/v1/responses`.

### 2. Reasoning effort is one key, sent as the client's own `reasoning` option

`ARCHMAX_REASONING_EFFORT` goes to `ChatOpenAI`'s `reasoning: { effort }`. In chat mode it is sent as
`reasoning_effort`, which LiteLLM also maps per provider. The value is passed through unvalidated: the accepted levels
differ per provider and LiteLLM version (`none` … `max`), and the endpoint refuses a bad one.

The chat-mode warning is one `warning` event at assembly. It is emitted where assembly resolves the env-configured
model (the default factory path), not inside `createChatModel`, which has no event stream. A host-supplied model is
never warned about.

### 3. Remove the passback; keep the role default for chat mode

`withReasoningPassback` and its `AsyncLocalStorage` plumbing are deleted. `withAssistantRoleDefault` stays: it fixes
proxies that return no role on chat completions, which is not reasoning code, and it applies to chat mode only. The
Responses client does not use those converters.

### 4. Delete prompt caching outright

`src/workflow/prompt-cache.ts` goes, together with:
- the cache strategy resolution and the mixed-strategy `warning` in `compose.ts`;
- the static-block marker in `governance.ts` (`applySystemMessage` keeps its two blocks);
- `threadCacheMiddleware`;
- `promptCache`, `settings.prompt_cache` and the two env keys;
- the `cache` field of `prompt-shaping`.

What stays in `compose.ts` is the per-state model and model-id resolution, which pricing and the per-state model need:
`resolveStateModels` loses its strategy map and keeps the rest.

With no runtime override, Deep Agents' own caching middleware for `ChatAnthropic` / `ChatBedrockConverse` stays
installed at its default five-minute lifetime. That is what a host gets, and it can set a different lifetime by
passing LangChain's middleware itself.

- *Alternative:* keep the per-message markers on chat mode only. Rejected: LiteLLM's flag gives chat mode the same two
  breakpoints, and markers sent by the client switch the flag off.

### 5. Live suite, keyed by models, skipped by default

`src/live/` (outside `src/behaviour/`, which uses a scripted model). It uses `describe.skipIf(!ARCHMAX_LIVE_MODELS)`, and
`npm test` excludes `src/live/`, so it stays offline even when `.env` names models. It reads the endpoint from the usual `ARCHMAX_*` keys and runs once per id in
`ARCHMAX_LIVE_MODELS` (comma-separated), in each API mode the suite is given, streamed and not.

Per model, on a small workflow in the suite's own fixture workspace:
1. **A two-call tool loop with reasoning.** It checks that the second call is accepted and that its input carries the
   first response's reasoning output item byte for byte, captured with a recording `fetch`.
2. **A state change, then another reasoning call.** Same checks.
3. **A park and a resume.** Same checks.
4. **Claude ids only:** a second call reports `cacheReadTokens > 0` on `model-usage`, which needs the proxy flag. The
   suite says so when it skips.

Recording the request rather than trusting "no error" is the point: a lost reasoning item is accepted silently.

## Risks / Trade-offs

- **[A middleware edits a model's `AIMessage` after the fact]** On Responses, LangChain sends `response_metadata.output`,
  not the edited content or tool calls, so the edit never reaches the model. → Audit task: list every place the
  runtime or Deep Agents rewrites a model-authored `AIMessage` (summarization, dangling tool calls, refusals, automated
  state markers). Keep `response_metadata` consistent, or drop `output` when editing.
- **[Text-only block-list tool results are sent as JSON on Responses]** Found in implementation: Deep Agents'
  `read_file` always returns `[{ type: "text", text }]`, and LangChain's Responses converter stringifies any block list
  without an image. → `toolResultTextMiddleware` sends a text-only result as its text on the request (both
  compositions). It is marked as a `shortcut:` until LangChain converts these lists itself; a test pins the upstream
  behaviour so we notice.
- **[LiteLLM marks the last system block, which is the volatile block]** When the state changes or the clock bucket
  moves, the system cache is written again from the static block on. The runtime's own marker kept the static block
  cached across that. → Accepted; it is the endpoint's caching to tune (`cache_control_injection_points` can target a
  specific index). The live suite reports the cache counts.
- **[DeepSeek through `/v1/responses`]** Its thinking mode needs `reasoning_content` on every assistant turn. LiteLLM
  rebuilds it from the reasoning item, or fills `" "`. Unverified. → The live suite covers a DeepSeek id; directly
  against DeepSeek, `ARCHMAX_API_MODE=chat` without reasoning.
- **[Session size]** Each assistant turn's checkpoint carries its output items, encrypted reasoning included (kilobytes
  per turn). → Accepted; that is the state that makes reasoning survive.
- **[Breaking]** Stored workflows with `settings.prompt_cache` stop loading, hosts passing `promptCache` stop
  compiling, and deployments on a Responses-less endpoint must set `ARCHMAX_API_MODE=chat`. → A minor release (2.5.0); the
  changelog lists each step.

## Migration Plan

Minor release (2.5.0). For consumers:
- Delete `settings.prompt_cache` and `promptCache`.
- Behind LiteLLM, set `enable_anthropic_prompt_caching: true` for Claude.
- On an endpoint without `/v1/responses`, set `ARCHMAX_API_MODE=chat`.

Rollback is a revert. Sessions checkpointed on the Responses API replay on chat completions without their reasoning,
and the reverse replays without it too. No data migration.
