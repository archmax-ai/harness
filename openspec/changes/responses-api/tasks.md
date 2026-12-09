## 1. Model configuration (`src/env.ts`)

- [ ] 1.1 Add `ARCHMAX_API_MODE` (`responses` default, `chat`) and `ARCHMAX_REASONING_EFFORT` to `AgentEnv` / `loadEnv`. An unknown mode throws, naming the key and the accepted values. Verify with `src/env.test.ts` cases for the default, `chat`, an unknown value, and the effort passed through.
- [ ] 1.2 Make `createChatModel` build `ChatOpenAI` with `useResponsesApi: true` unless the mode is `chat`, and pass `reasoning: { effort }` when set. Keep `withAssistantRoleDefault` on the chat path only. Verify with `env.test.ts` assertions on the built model's fields (no network).
- [ ] 1.3 Delete `withReasoningPassback`, `stepsWithin`, `assistantReasoning`, `withReasoning`, `isAsyncIterator` (if now unused) and their tests. Verify that `grep -n "reasoning_content" src/env.ts` finds only the docstring for chat mode, and that `npm run typecheck` passes.
- [ ] 1.4 Emit one `warning` event at assembly when the env-configured model runs in `chat` mode with a reasoning effort set, and none for a host-supplied model. Verify with an assembly test for each case.

## 2. Remove prompt caching

- [ ] 2.1 Delete `src/workflow/prompt-cache.ts` and its tests. In `src/assembly/compose.ts`, drop the cache strategy, `createProviderCacheMiddleware`, `threadCacheMiddleware`, `resolvePromptCacheConfig` and the mixed-strategy warning. `resolveStateModels` keeps model and model-id resolution. Verify that the per-state model and pricing tests in `src/behaviour/models.test.ts` still pass.
- [ ] 2.2 In `src/workflow/governance.ts`, drop the marker argument of `applySystemMessage` and `cacheStrategyFor` / `cacheStrategy` / `cacheTtl` from the shaping context; the system message stays `[static, volatile]`. Verify with a governance test that no system block carries `cache_control` and that the static block is byte-identical across two states.
- [ ] 2.3 Remove `promptCache` from `createAgent`'s params (`src/assembly/index.ts`) and `loadPromptCacheEnv` from `src/env.ts`. Verify that `npm run typecheck` passes and that a type test passing `promptCache` fails to compile.
- [ ] 2.4 Remove `settings.prompt_cache` from `src/machine/spec-schema.ts`, `types.ts` and `machine.ts`, and `machinePromptCacheSettingsSchema` / `MachinePromptCacheSettings` from `src/public/spec.ts`. Verify with a spec-schema test that `settings: { prompt_cache: {...} }` fails loading naming `prompt_cache`.
- [ ] 2.5 Drop `cache` from the `prompt-shaping` event (`src/core/events.ts` and its console line) and from `src/cli/state-flow.ts`. Verify that the events test asserts `{ type: "prompt-shaping", withheld }` only.
- [ ] 2.6 Delete `src/behaviour/prompt-caching.test.ts` and the caching cases elsewhere; keep or move any static-prefix assertions into the governance test from 2.2. Verify that `npm test` passes.

## 3. Responses-path audits

- [ ] 3.1 List every place the runtime or Deep Agents rewrites a model-authored `AIMessage` (summarization, dangling tool calls, refusals, automated-state markers, handoff). For each, make sure what the model sees on Responses (`response_metadata.output`) matches the edit, or drop `output` when editing. Record the list in a comment at the seam, and verify with a unit test per rewrite that the converted Responses input reflects it.
- [ ] 3.2 Find `ToolMessage`s whose content is a text-only block list; on Responses LangChain stringifies those to JSON. Send their text as a string. Verify with a unit test converting each through LangChain's Responses input converter: the output is the text, not JSON.

## 4. Live suite

- [ ] 4.1 Add `src/live/` with a fixture workspace: one workflow with a tool, a state change and a human park. Add a recording `fetch` that captures each request body. Skip the suite unless `ARCHMAX_LIVE_MODELS` is set. Verify that `npm test` with the variable unset reports the suite skipped.
- [ ] 4.2 Per model id, API mode and streaming setting: a reasoning tool loop, a state change and a park/resume. Each later call's request must carry the earlier response's reasoning output item byte for byte (Responses mode), and every call must succeed. Verify by running it against the updated LiteLLM proxy, with Claude on `anthropic/` and `bedrock/`, an OpenAI reasoning model, DeepSeek and Gemini, and recording the results in the PR.
- [ ] 4.3 For Claude ids, assert `cacheReadTokens > 0` on the second call's `model-usage`, with a skip message naming `enable_anthropic_prompt_caching` when it is 0. Verify by running it against the proxy with the flag on and recording the counts in the PR.
- [ ] 4.4 Document how to run the live suite (variables, proxy flag) in `CONTRIBUTING.md`. Verify that the instructions reproduce 4.2 from a clean shell.

## 5. Docs, README, skill, spec

- [ ] 5.1 `docs/src/content/docs/reference/configuration.md`: add `ARCHMAX_API_MODE` and `ARCHMAX_REASONING_EFFORT`, remove the prompt-cache keys, and add a "Behind LiteLLM" section (reasoning on `/v1/responses`, `enable_anthropic_prompt_caching`, `cache_control_injection_points` for `vertex_ai/`). Verify with `npm run docs:build`.
- [ ] 5.2 `reference/public-api.md` (remove `promptCache` and the spec-schema exports, update `prompt-shaping`), `reference/machine-spec.md` (`settings`), and `guides/token-efficiency.md` (caching is the endpoint's job). Verify with `npm run docs:build` and the public-API-vs-docs test in `npm test`.
- [ ] 5.3 `reference/changelog.md`: a breaking entry with the three migration steps. Verify that the links resolve in `npm run docs:build`.
- [ ] 5.4 `README.md`: model setup with the API mode, and the LiteLLM recommendation for reasoning and Claude caching. Verify by reading it against the configuration page.
- [ ] 5.5 `skills/archmax-harness/references/workflow-schema.md` (drop `settings.prompt_cache`) and `references/backend-integration.md` (drop `promptCache`, add the two keys). Verify with `grep -rn "prompt_cache\|promptCache" skills/` returning nothing.
- [ ] 5.6 Verify that `npx openspec validate responses-api` passes, then that `npm run typecheck`, `npm test` and `npm run build` pass.
