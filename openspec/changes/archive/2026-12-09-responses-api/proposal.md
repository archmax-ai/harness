## Why

The env-configured model talks chat completions, a format with no field for a model's reasoning. To keep reasoning
between the model calls of a turn, the runtime patches `ChatOpenAI` to copy provider extensions
(`reasoning_content`, #65) from responses into requests by hand, and it places Anthropic `cache_control` markers by
hand for Claude behind an OpenAI-compatible endpoint (#94). Both are provider mechanics the runtime has no business
owning, and both break when a provider or LiteLLM changes its shapes.

LangChain carries reasoning itself on the OpenAI Responses API (`useResponsesApi`). It replays each response's output
items, encrypted reasoning included. LiteLLM serves every provider on `/v1/responses` and converts reasoning per
provider; for Claude it puts the signed thinking blocks into the reasoning item's `encrypted_content`. Claude prompt
caching is a LiteLLM proxy setting (`enable_anthropic_prompt_caching`) that applies on that route too. So the runtime can
drop both pieces of provider code.

## What Changes

- **BREAKING (configuration):** the env-configured model calls the Responses API by default. LangChain replays each
  call's output, reasoning included, on the next call. A new `ARCHMAX_API_MODE` key (`responses`, the default, or
  `chat`) keeps chat completions for endpoints that serve no `/v1/responses` (vLLM, Together, DeepSeek directly).
- **New:** `ARCHMAX_REASONING_EFFORT` sets the reasoning effort the env-configured model requests.
- **BREAKING:** the chat-completions reasoning passback (#65) is removed. On `ARCHMAX_API_MODE=chat` the model's
  reasoning is not sent back. A reasoning effort configured there makes assembly emit a `warning` saying so.
- **BREAKING (public API and workflow schema):** prompt caching leaves the runtime entirely.
  - Removed: the `promptCache` option of `createAgent`, `settings.prompt_cache` in `workflow.yaml` (a spec that sets it
    no longer loads), `ARCHMAX_PROMPT_CACHE`, `ARCHMAX_PROMPT_CACHE_TTL`, `machinePromptCacheSettingsSchema` and
    `MachinePromptCacheSettings`.
  - Removed: the runtime's own `cache_control` markers on the system block and on messages, and the cache strategy the
    `prompt-shaping` event reported.
  - Claude through LiteLLM is cached by the proxy (`enable_anthropic_prompt_caching`, or per-deployment
    `cache_control_injection_points`).
  - A host's own `ChatAnthropic` or `ChatBedrockConverse` is cached by Deep Agents, as before.
  - OpenAI and Gemini cache prefixes automatically.
- **Kept:** the system message stays two blocks, a byte-identical static block and then the volatile block, so every
  automatic prefix cache keeps serving it. Pricing, including `ARCHMAX_PRICE_CACHE_READ` / `ARCHMAX_PRICE_CACHE_WRITE`,
  and the cache token counts on `model-usage` are unchanged.
- **New:** a live model suite runs a tool loop with reasoning across a state change and a park, streamed and
  unstreamed, for each model listed in `ARCHMAX_LIVE_MODELS`. It is skipped when no models are listed.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `assembly`:
  - "Model configuration" gains the Responses API default, `ARCHMAX_API_MODE`, `ARCHMAX_REASONING_EFFORT` and the
    chat-mode reasoning warning.
  - "`createAgent` mirrors `createDeepAgent`" loses `promptCache` from the harness's options.
  - "Prompt cache and pricing options" becomes "Pricing options": the per-state model id is still resolved, the cache
    strategy is not.
- `runtime`: "Prompt caching" is replaced by "The system message keeps a stable prefix": the two-block system message,
  the byte-identical static block and tool order, no marker written by the runtime, and a `prompt-shaping` event that
  names only the withheld tools.
- `workflow-spec`: "Settings, tests, runtime and metadata" no longer accepts `settings.prompt_cache`.

## Impact

- **Code:**
  - `src/env.ts`: `createChatModel` builds the Responses client; `withReasoningPassback` and `loadPromptCacheEnv` are
    removed. `withAssistantRoleDefault` stays for chat mode.
  - `src/workflow/prompt-cache.ts` is deleted, with its wiring in `src/assembly/compose.ts` and
    `src/workflow/governance.ts`.
  - `src/assembly/index.ts` (`promptCache`), `src/machine/` (`settings.prompt_cache`), `src/public/spec.ts`,
    `src/core/events.ts` and `src/cli/state-flow.ts` (`prompt-shaping`).
  - Tests: `src/env.test.ts`, `src/behaviour/prompt-caching.test.ts` and the caching cases elsewhere, plus a new live
    suite.
- **Dependencies:** none added. The Responses client is in the installed `@langchain/openai`.
- **Who notices:**
  - Deployments behind LiteLLM turn on `enable_anthropic_prompt_caching` for Claude.
  - Deployments on endpoints without `/v1/responses` set `ARCHMAX_API_MODE=chat`.
  - Hosts that passed `promptCache`, and workflows that set `settings.prompt_cache`, remove them.
  - Released as **major**.
- **`docs/`:**
  - `reference/configuration.md`: the new keys, the removed cache keys, and a LiteLLM section on reasoning and Claude
    caching.
  - `reference/public-api.md`: `promptCache`, `prompt-shaping`, and the spec-schema exports.
  - `reference/machine-spec.md`: `settings`.
  - `guides/token-efficiency.md`: caching is the endpoint's job.
  - `reference/changelog.md`: a breaking entry with the migration steps.
- **README.md:** the model setup and the LiteLLM recommendation for reasoning and Claude caching.
- **`skills/archmax-harness/`:** `references/workflow-schema.md` (`settings.prompt_cache` removed) and
  `references/backend-integration.md` (`promptCache` removed, `ARCHMAX_API_MODE`, `ARCHMAX_REASONING_EFFORT`).
