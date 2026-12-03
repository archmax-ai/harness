## Why

The env-configured model (`createChatModel`) loses the model's reasoning between model calls on
every endpoint that doesn't return it as `reasoning_content`, the one field #65 sends back (issue #89).
`@langchain/openai`, up to its latest release (1.8.6), reads only `reasoning_content` from a
response. The encrypted reasoning that OpenRouter returns (`reasoning_details`) and Bedrock returns
(`thinking_blocks`) is dropped when the response is read, so the next call of the turn's tool loop
starts without it.

This is a correctness fix, not an optimization. Measured against a LiteLLM proxy (v1.102.1) with
gpt-6-luna:

- **OpenRouter:** reasoning comes back as `provider_specific_fields.reasoning_details`, a
  `reasoning.encrypted` item. Echoed as a top-level `reasoning_details` on the assistant message, it
  reaches the model again: 251 prompt tokens against 238 without it. Echoed anywhere else, it doesn't.
  A corrupted blob is accepted *silently* at 238, so a lost or broken echo raises no error.
- **Bedrock:** reasoning comes back as `thinking_blocks` (`redacted_thinking` with encrypted `data`).
  LiteLLM v1.102.1 never forwards that `data` to Bedrock, so no client-side change helps on that
  version. The fix is written for an up-to-date proxy, so Bedrock reasoning flows once the proxy is
  upgraded.

## What Changes

- **Reasoning is kept from every response.** `createChatModel` keeps `reasoning_details` (top-level,
  or nested under `provider_specific_fields`) and `thinking_blocks` on the assistant message,
  alongside the `reasoning_content` LangChain already keeps, streaming or not. A streamed
  response's reasoning is assembled into the same value a non-streaming response would carry.
- **Reasoning is sent back in the field the endpoint reads.** Each of the three fields goes back
  top-level on its assistant turn, exactly as received. Once any assistant turn in a request carries
  a field, every assistant turn carries it, with an empty value (`""` or `[]`) where the model didn't
  reason: the runtime's notes, and model turns where adaptive reasoning spent nothing. #65's rule,
  extended from one field to three, each field independent of the others.
- **No setting.** Reasoning goes back whenever the endpoint returns it. A deployment that doesn't want
  to pay for resent reasoning turns reasoning off for the model.
- A request with no reasoning anywhere goes out exactly as before. No option, event, export or
  message shape changes. Released as a patch.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `assembly`: "Model configuration" states that the env-configured model keeps each response's
  reasoning (`reasoning_content`, `reasoning_details`, `thinking_blocks`) and sends it back on its
  assistant turn, with empty values on turns without reasoning. #65's `reasoning_content` passback,
  which shipped without a requirement, is folded into the same rule.

## Impact

- **Code**: `src/env.ts`: the response-conversion seams `createChatModel` already patches (role
  default) gain the read side; `withReasoningPassback` generalizes from one field to three.
  `src/env.test.ts`.
- **Who gets it**: the env-configured model only, for every role (`agent`, `grader`, `judge`). A
  model a host supplies through `model` or `modelFactory` is untouched, as with #65.
- **Cost**: resent reasoning is input on every later call. It sits in the cacheable prefix of
  earlier assistant turns, so on a cached path it's billed mostly at the cache-read rate.
- **Session size**: each assistant turn's checkpointed message carries its reasoning blob (1.5–5 KB
  observed).
- **`docs/`**: `reference/configuration.md` (the model endpoint section gains a short "Reasoning"
  paragraph covering the three fields and the LiteLLM ≤ v1.102.1 Bedrock limit; #65's changelog
  entry already links there but the section never covered it), `reference/changelog.md`.
- **README.md**: nothing there covers model reasoning.
- **`skills/archmax-harness/`**: no authoring or wiring surface changes.
