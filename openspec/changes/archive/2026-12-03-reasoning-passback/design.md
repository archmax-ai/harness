## Context

`createChatModel` (`src/env.ts`) patches its `ChatOpenAICompletions` in two places today:

- `withAssistantRoleDefault` wraps the two response converters, `_convertCompletionsMessageToBaseMessage`
  (whole message) and `_convertCompletionsDeltaToBaseMessageChunk` (streaming delta).
- `withReasoningPassback` (#65) captures each assistant message's `reasoning_content` where messages
  enter (`_generate`, `_streamResponseChunks`, `_streamChatModelEvents`), keeps it in an
  `AsyncLocalStorage` store per call, and attaches it to the assistant params in `completionWithRetry`.

`@langchain/openai`'s converters copy `reasoning_content` from a response into `additional_kwargs` and
nothing else (1.8.5 locked, unchanged in 1.8.6). Its request builder never sends arbitrary
`additional_kwargs` back. So both ends need the harness: the read side for the two new fields, the write
side for all three.

What a LiteLLM v1.102.1 proxy returns, measured with gpt-6-luna:

| Route | Response field | Item | Streamed |
|---|---|---|---|
| OpenRouter | `provider_specific_fields.reasoning_details` | `{type: "reasoning.encrypted", data, format, id, index}` | not observed: no streamed call reasoned |
| Bedrock | `thinking_blocks` (plus `reasoning_content: ""`, plus the same blob as `provider_specific_fields.reasoningContentBlocks`) | `{type: "redacted_thinking", data}` | one whole block in one delta |

Echo results: OpenRouter reads a top-level `reasoning_details` only (238 → 251 prompt tokens) and
silently drops a corrupted one. Every turn without reasoning was accepted with the field omitted or
empty (`[]`), in both positions, on both routes. On Bedrock nothing reaches the model on v1.102.1.

## Goals / Non-Goals

**Goals:**

- Reasoning from any of the three fields survives from response to the next request byte for byte,
  streaming or not.
- The streamed value equals what the unstreamed response would carry, whatever the endpoint repeats
  across deltas.

**Non-Goals:**

- **Claude thinking streamed in pieces.** Claude would not reason through the proxy, so its streamed
  `thinking_blocks` shape is unobserved. See Risks.
- Models a host supplies (`model`, `modelFactory`): untouched, as with #65.
- **A consumer's `streamEvents` v3.** That path (`_streamChatModelEvents`) turns raw deltas into
  content-block events without calling the delta converter. Even `reasoning_content` arrives there
  as a `reasoning` block, not in `additional_kwargs`, so #65's read side never covered it either.
  The write side still applies. The harness's own turns stream through LangGraph's `messages` mode,
  which drives `_streamResponseChunks`.
- `provider_specific_fields` as a whole: not kept and not sent (see Decision 2).
- Working around LiteLLM ≤ v1.102.1's Bedrock forwarding: documented, not patched.

## Decisions

### 1. The read side lives in the converter seams `createChatModel` already patches

The whole-message converter result gets `reasoning_details` and `thinking_blocks` copied from the raw
message into `additional_kwargs`, next to the role normalization. It's the one place that sees both
the raw response and the message LangChain builds. *Alternative:* reading `__raw_response` after the
fact (`includeRawResponse`). That puts the full raw response on every message and in every checkpoint.

### 2. `reasoning_details` is moved up a level and kept top-level; `provider_specific_fields` is dropped

The message keeps `additional_kwargs.reasoning_details`, whether the response had it top-level or
under `provider_specific_fields`. That's the field the endpoint reads back, so read and write use one
name. `provider_specific_fields` itself isn't kept: echoing it was shown to do nothing on OpenRouter,
and on Bedrock it duplicates `thinking_blocks` (another 5 KB per turn).

### 3. Streamed reasoning is assembled per call, not by LangChain's chunk merge

LangChain's chunk merge (`_mergeDicts`/`_mergeLists`) concatenates every string except `type`, `id` and
`name`, and merges list items only by `index`. A `format` repeated on each delta comes out doubled. A
block streamed without `index` comes out split. The endpoint then drops the blob *silently*. So the
delta seam doesn't put the two fields on the chunks. It accumulates them from the raw deltas into the
per-call store #65 already keeps (each streaming step already runs inside it). When the stream ends,
it yields one final chunk carrying the assembled fields. LangChain then merges each value exactly once.

Assembly rules:

- An item **with `index`** merges into the item at that index. The content fields `text`, `thinking`
  and `summary` concatenate in order. Every other field keeps its first non-empty value.
- An item **without `index`** is a complete block and is appended. That's the observed Bedrock shape.

`reasoning_content` stays with LangChain: it is a plain string, and plain-string concatenation is right
for it.

*Alternative:* keep the fields on each chunk and let LangChain merge them. It is correct for the one
streamed shape observed (Bedrock: one whole block per delta). But it corrupts both shapes we can't rule
out, and the corruption fails silently.

### 4. The write side is #65's rule over a table of fields

`withReasoning` goes from one field to a table: `reasoning_content → ""`, `reasoning_details → []`,
`thinking_blocks → []`. Each field is decided on its own: once any assistant message carries it, every
assistant param gets its value or the empty one. The pairing check (one assistant param per assistant
message, else nothing attached) runs once for all fields. Values are sent as stored, never re-shaped.

### 5. No setting

Leaving out reasoning that the endpoint returned would knowingly degrade the model. The way to save
the tokens is to turn reasoning off for the model.

## Risks / Trade-offs

- [Claude `thinking` streamed in pieces without `index` would be appended as many blocks, each
  without a valid signature] → Out of scope. The spike couldn't make Claude reason through the proxy.
  The rule lives in one assembly function, so covering Claude later means changing that function and
  adding its fixture.
- [The OpenRouter streamed shape is unobserved] → Decision 3 handles both `format`-on-every-delta and
  `format`-once. Unit tests pin both.
- [Echo failures are silent] → Tests assert byte equality from response to request, streaming and not,
  for each field. "No error" never counts as a pass.
- [A future `@langchain/openai` starts keeping these fields itself, so they'd arrive twice] → The read
  side writes a field only when the converted message doesn't already carry it. The streamed-shape test
  fails on any doubling after a dependency bump.
- [Bedrock can't be verified end to end on LiteLLM ≤ v1.102.1] → Documented in the model endpoint
  section. The unit tests cover the harness's side.
- [Bigger checkpoints: 1.5–5 KB of reasoning per assistant turn] → Accepted. The field LangChain
  already keeps for `reasoning_content` carries the same kind of data.

## Migration Plan

None. A patch release. Requests without reasoning are unchanged. Rollback is a revert.
