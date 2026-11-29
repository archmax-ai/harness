# Tasks

## 1. Markers on the session's messages

- [x] 1.1 `src/workflow/prompt-cache.ts`: `withThreadCacheMarkers` (D-a, D-b, D-c). Verify `prompt-cache.test.ts`: a turn's first call marks the member's message once; a later call marks the opening message and the last; a string tool result becomes one marked text block, its text unchanged; an image reads' message ends in a marked `image_url` block; a standard data block is skipped; an empty message stays unmarked; the opening message summarized away leaves only the last marked; the input messages are unchanged.
- [x] 1.2 `threadCacheMiddleware` and `compatCacheMarker`; governance marks the static block through `compatCacheMarker` (D-d, D-e). Verify `prompt-cache.test.ts`: the handler receives the marked messages and the state untouched; a call given no marker passes through as it is.
- [x] 1.3 Install the middleware in `src/assembly/compose.ts` after the file-read middleware, asking the strategy of the model in force for the call's state. Verify `src/behaviour/prompt-caching.test.ts`: over two turns of tool steps on a `ChatOpenAI` serving Claude, each call marks its last message and its turn's opening message and nothing else; the transcript carries no marker; a `gpt-5` model and caching turned off mark no message. The test fails with the middleware removed.
- [x] 1.4 The wire format through the SDK's `createChatModel`: two consecutive calls; the markers reach the JSON on the opening user message and the last `tool` message, and the second call's messages up to the first call's last are byte-identical once markers are removed.

## 2. Documentation

- [x] 2.1 `docs/`: `guides/token-efficiency.md` (the layers, the clock note, the mechanism table, the
      thread markers, where caching misses), `reference/configuration.md`,
      `reference/public-api.md` (`promptCache`), `reference/changelog.md` (2.4.3).
- [x] 2.2 `skills/archmax-harness/references/backend-integration.md`: the `promptCache` row.

## 3. Wrap up

- [x] 3.1 `npm run typecheck`, `npm test`, `npm run lint`, `npm run build`.
- [x] 3.2 Sync the delta specs into `openspec/specs/` and archive the change.
