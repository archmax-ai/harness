## 1. Runtime

- [x] 1.1 Add `src/workflow/prompt-cache.ts`: `marksCallsOn`, `withSystemCacheMarker`, `withThreadCacheMarkers` and `claudePromptCacheMiddleware` (LangChain `createMiddleware`). Verify with `src/workflow/prompt-cache.test.ts`, including the JSON `ChatOpenAI` sends on chat completions and on the Responses API.
- [x] 1.2 Install it after the host's middleware in both compositions (`compose.ts` with the first system block, `plain.ts` with the last). Verify with `src/behaviour/prompt-caching.test.ts` (governed, plain, not Claude, Responses API, host markers) and the prompt-shaping test in `src/assembly/assembly.test.ts`.

## 2. Docs, README, skill, spec

- [x] 2.1 Update the token-efficiency guide, the configuration reference (Behind LiteLLM), the public API page, the changelog (2.9.0), `README.md` and `skills/archmax-harness/references/backend-integration.md`. Verify that no page still says the harness places no cache markers.
- [x] 2.2 Sync the `runtime` delta into `openspec/specs/runtime/spec.md` and archive the change. Verify with `openspec validate --specs`.
