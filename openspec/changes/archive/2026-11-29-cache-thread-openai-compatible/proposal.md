## Why

On Claude behind an OpenAI-compatible endpoint (a LiteLLM proxy, OpenRouter, any gateway that
takes `ChatOpenAI`), a governed session caches only the tool schemas and the static system block.
That is the one `cache_control` marker the runtime places. Everything after it is billed at the
full input rate on every model call: the volatile block, the session's earlier turns, and the
current turn's own tool calls and results. A session's messages are kept until Deep Agents
summarizes them, so in a long session they are most of every call.

A governed session of three turns and ten model calls (three file reads, an advance and a reply,
then two follow-ups), run through `createAgent` and the SDK's own `ChatOpenAI` with the requests
recorded, shows it. Every call carried one marker, on the static block. Replayed against
Anthropic's caching rules, the share of each call's prompt read from the cache fell from 83% on
the second call to 45% on the tenth, and the uncached part grew from 6,000 to 35,000 characters
as the session grew. The input came to 57% of its uncached cost. With markers on the call's
last message and on the message that opened the turn, it came to 37%, and the tenth call read
91% of its prompt from the cache.

Only this path is affected. On `ChatAnthropic` and `ChatBedrockConverse` LangChain's caching
middleware already places a breakpoint after the last message. The platform that hosts the
harness found and fixed the same gap in its own ungoverned design agent.

## What Changes

- **The session's messages are cached on Claude behind an OpenAI-compatible endpoint.** On every
  model call whose model is in the `anthropic-compat` strategy, the runtime places the same
  `ephemeral` marker, with the configured lifetime, on the last content block of two messages
  beside the static block's: the request's last message, so each call reads what the call before it
  wrote and writes only what is new; and the human message that opened the turn, a read point at
  the same position on every call of the turn. That is three breakpoints in all, within
  Anthropic's four.
- **Every user and tool message is sent as content blocks** on that path, marked or not, so a
  message is sent in the same form on every call and a gateway cannot tell a marked block from an
  earlier unmarked string.
- **The markers live on the request only.** They are placed after the image reads add their
  messages, so they land on the messages as sent, and the checkpoint, the transcript and the
  events never carry one.
- **The strategy is the one already reported.** A call is marked when the model in force for its
  state is in `anthropic-compat`, the rule the static block's marker follows. `promptCache`,
  `settings.prompt_cache` and `ARCHMAX_PROMPT_CACHE` / `ARCHMAX_PROMPT_CACHE_TTL` govern the new
  markers: nothing new to configure.
- No option, event, export or message changes shape. Released as a patch.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime`: "Prompt caching" places markers on the call's last message and the turn's opening
  message on the `anthropic-compat` path, sends every user and tool message as content blocks
  there, and keeps the markers off the session's messages. "The volatile "Current state" block"
  says the block stays out of the static prefix, which a cached session's messages now follow.

## Impact

- **Code**: `src/workflow/prompt-cache.ts` (`withThreadCacheMarkers`, `threadCacheMiddleware`,
  `compatCacheMarker`), `src/workflow/governance.ts` (the static block's marker through
  `compatCacheMarker`), `src/assembly/compose.ts` (the middleware, after the image reads).
- **Cost**: a call late in a long session costs a fraction of what it does now. Each call now
  writes its new messages to the cache, at the cache-write rate (1.25× input on `5m`), so a
  single-call turn whose cache has expired pays that rate on the session's messages once instead of
  the input rate. A turn of two calls already comes out ahead.
- **Not changed**: what a state discloses, and where the volatile block sits. A new state's tool
  list and a changed volatile block still re-write what follows them, as the token-efficiency guide
  describes.
- **`docs/`**: `guides/token-efficiency.md`, `reference/configuration.md`,
  `reference/public-api.md`, `reference/changelog.md`.
- **`skills/archmax-harness/`**: `references/backend-integration.md` (the `promptCache` row).
- **README.md**: nothing names prompt caching.
