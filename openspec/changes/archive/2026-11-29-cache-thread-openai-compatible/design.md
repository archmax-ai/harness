## Context

- **Where the marker is placed today.** Governance writes the system message as `[static,
  volatile]` blocks and, when the strategy for the call's state is `anthropic-compat`, puts
  `cache_control: { type: "ephemeral", ttl }` on the static block (`applySystemMessage`). No message
  carries a marker, and Anthropic caches only up to a marker.
- **Render order.** A provider caches `tools` → `system` → `messages` as one prefix. The static
  block's marker therefore caches the disclosed tools and the static prefix; a marker on a message
  caches everything before it, the volatile block included.
- **Middleware order** (outermost first): the park site, `todo`, the interpreter, the workflow
  instrumentation (governance), the file-read middleware (the image reads among them), LangChain's
  provider cache for a native strategy, then the host's middleware. The image reads add a human
  message after a batch of tool results, on the request only.
- **Serialization.** `ChatOpenAI` passes a text block through unchanged, extra keys included, and
  an OpenAI-format `image_url` block too. It rebuilds LangChain's standard data blocks
  (`{ type: "image", source_type, … }`), dropping any extra key.
- **The native paths.** LangChain's Anthropic and Bedrock middlewares already break after the last
  message. Nothing changes for them.

## Goals / Non-Goals

**Goals:**

- Each model call of a governed session on Claude behind an OpenAI-compatible endpoint reads from
  the cache what the call before it sent, earlier turns included.
- Keep earlier turns cached when a gateway drops a marker on a tool result.
- Never change what the session stores.

**Non-Goals:**

- Moving the volatile block out of the system message. It holds the state's instructions, and
  where it sits decides their authority: a gateway such as LiteLLM folds every system message into
  the top-level system prompt, so only a user message would move it past the messages. That changes
  how every governed session is prompted and needs an evaluation on real models.
- Keeping the tool list fixed across states. Per-state disclosure is deliberate (see the
  token-efficiency guide, "Where caching misses").

## Decisions

### D-a. Two message markers: the call's last message and the turn's opening message

On an `anthropic-compat` call the runtime places the static block's marker, unchanged, on the last
content block of:

1. **the request's last message.** It moves forward with each call, so each call reads what the
   previous call wrote and writes only what is new since;
2. **the human message that opened the turn.** It sits at the same position on every call of the
   turn, so every call reads the earlier turns from it even where a gateway drops the marker on a
   tool result, or a step adds more positions than the provider's lookback reaches.

On a turn's first call the two are one message and carry one marker. With the static block's,
that is at most three breakpoints, within Anthropic's limit of four. Marker 2 costs nothing extra:
the provider wrote that position on the turn's first call, as the then-last message.

*Not chosen:* only the last message (a gateway that drops markers on tool results would leave each
call reading only the static prefix); a marker on every message (Anthropic refuses more than four).

### D-b. The opening message is found in the session's messages

The middleware takes the last human message of `request.state.messages` and finds it in
`request.messages` by id. The session's messages are asked, not the request's, because the image
reads' messages are human messages too and exist only in the request. When the request does not
carry it (summarized away), only the last message is marked.

### D-c. Which block, and the form every message is sent in

The marker goes on the last block `ChatOpenAI` carries it on: a non-empty text block or an
`image_url` block. A message with no such block stays unmarked. Every user and tool message whose
content is a string is sent as one text block, marked or not. The next call sends unmarked a
message the previous call marked; were it then a string, a gateway that told a string from one text
block would miss the cache from that message on. An assistant message is never marked and is sent
as it is.

### D-d. A middleware after the image reads, on the request only

`threadCacheMiddleware` sits after the file-read middleware, before LangChain's native cache and
the host's middleware. It hands the handler a request with copies of the changed messages and
returns no state update, so:

- the markers land on the messages as sent, an image message included;
- the checkpoint, the transcript and the events keep their messages unmarked;
- markers never pile up from one call to the next.

### D-e. One rule decides both markers

`compatCacheMarker(strategy, ttl)` gives the marker for an `anthropic-compat` call and nothing
otherwise. Governance uses it for the static block. The middleware asks it for the strategy of the
model in force for the call's state (`stateModels.cacheStrategyFor`), the same strategy governance
reads. A state on Claude behind an OpenAI-compatible endpoint gets the thread markers whatever the
workflow's own model is, and a `ChatAnthropic` call never does: Deep Agents already marks its
volatile block, and a fourth and fifth marker would exceed the limit.

## Risks / Trade-offs

- **A single-call turn after the cache expired costs more.** It pays the cache-write rate on the
  session's messages (1.25× input on `5m`, 2× on `1h`) instead of 1×. A turn of two calls already
  comes out ahead: a cached prefix is read at a tenth of the input rate or less. → Accepted.
- **The volatile block sits before the messages.** A call whose block differs from the previous
  call's (a new state, the next ten-minute clock bucket, a variable set, the terminal state's
  follow-up directive) writes the messages again. The static block's own marker keeps the tools and
  the static prefix read. → Bounded, documented.
- **The prefix changes on its own** where Deep Agents truncates an old `write_file` argument,
  where an image stops being attached, and at summarization. Each change rewrites what follows it
  once. → Bounded.
- **A gateway that refuses `cache_control` on a tool message.** LiteLLM and OpenRouter accept it,
  as the platform measured for its design agent. A gateway that drops it leaves marker 2. →
  Accepted.
