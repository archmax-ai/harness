## 1. Tests first (`src/env.test.ts`, extending "createChatModel reasoning passback")

- [x] 1.1 Let the stub endpoint answer with a given message (unstreamed) or a given list of deltas (streamed), and return both the converted `AIMessage` and the next request's body; verify the two existing #65 tests still pass on it
- [x] 1.2 Add failing tests for the read side, each asserting the value byte for byte: `provider_specific_fields.reasoning_details` lands as `additional_kwargs.reasoning_details`; a top-level `reasoning_details` likewise; `thinking_blocks` is kept; `provider_specific_fields` is not kept. Verify they fail on `main`
- [x] 1.3 Add failing streamed-assembly tests: (a) the observed Bedrock shape, one whole `redacted_thinking` block in one delta; (b) an indexed `reasoning_details` item split across deltas with `format` on every delta; (c) the same with `format` only on the first. Each must equal the unstreamed value. Verify they fail on `main`
- [x] 1.4 Add failing write-side tests: each field goes back top-level and unchanged on its assistant turn; a model turn without reasoning and a runtime note get `""` / `[]` per field; a field no turn carries is absent; fields decided independently. Verify they fail on `main`
- [x] 1.5 Add the pairing test: when the request's assistant params outnumber the assistant messages, none of the three fields is attached; also keep "no reasoning anywhere → request unchanged" covering all three fields

## 2. Read side (`src/env.ts`)

- [x] 2.1 In the whole-message converter seam, copy `reasoning_details` (moved up from `provider_specific_fields` when nested) and `thinking_blocks` into `additional_kwargs` when the converted message doesn't already carry them; verify 1.2 passes
- [x] 2.2 Find which streaming entries the agent loop actually drives (`_streamResponseChunks`, `_streamChatModelEvents`) on the installed `@langchain/openai`, and record it in a comment at the seam; verify by a test that a streamed `invoke` reaches the accumulator
- [x] 2.3 In the delta seam, accumulate the two fields from each raw delta into the per-call store with the assembly rules (indexed: concatenate `text`/`thinking`/`summary`, first non-empty value for every other field; no index: append), and yield one final chunk carrying them when the stream ends; verify 1.3 passes, including no doubled `format`

## 3. Write side (`src/env.ts`)

- [x] 3.1 Generalize `assistantReasoning`/`withReasoning` to the field table (`reasoning_content → ""`, `reasoning_details → []`, `thinking_blocks → []`), one pairing check for all fields; update the docstring from DeepSeek-only to the three endpoints; verify 1.4 and 1.5 pass

## 4. Spec, docs, release

- [x] 4.1 `docs/src/content/docs/reference/configuration.md`: a "Reasoning" paragraph under "Model endpoint": the three fields, empty values on turns without reasoning, no setting (turn reasoning off to save tokens), and LiteLLM ≤ v1.102.1 not forwarding Bedrock `thinking_blocks`; verify with `npm run docs:build`
- [x] 4.2 `docs/src/content/docs/reference/changelog.md`: an Unreleased entry linking the new paragraph; verify the link resolves in the docs build
- [x] 4.3 Verify `npx openspec validate reasoning-passback` passes
- [x] 4.4 Verify `npm run typecheck`, `npm test` and `npm run build` all pass
