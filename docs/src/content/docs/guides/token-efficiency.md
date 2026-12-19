---
title: Token efficiency and cost
description: What a governed session actually sends on every model call, how to shrink it, how prompt caching works, and how to read a session's tokens and cost.
---

A governed session's input-token cost is dominated by a **prefix that is re-sent on
every model call**: the tool schemas plus the static system prompt. A single
state's turn runs several model→tool→model iterations. Each one re-bills that
prefix in full unless the provider serves it from cache.

Measured on the bundled `order-lookup` example, one model call. Both columns were
measured with the same package and dependency versions, so the comparison
isolates the payload shaping. Today's column adds the file operations
(`copy_file`, `move_file`, `remove_file`), which came later, at their own
measured size:

| Component | pre-reduction | today |
| --- | --- | --- |
| Tool schemas | 21,731 (~5,430 tok) | 22,057 (~5,510 tok) |
| - `write_todos` alone | 12,175 | 12,175 (a default tool) |
| - the three file operations | — | 2,250 (default tools) |
| - `task` alone | 1,924 | 0 (disclosed in no state) |
| System prompt | 16,333 (~4,080 tok) | 9,321 (~2,330 tok) |
| **Prefix per model call** | **38,064 (~9,520 tok)** | **31,378 (~7,840 tok)** |

One tool dominates the surface: `write_todos` alone is more than half of the tool schemas.
It is a default tool, so a workflow without `tools.allow_always` keeps it. A workflow that
declares the list and leaves `write_todos` out drops its schema and its guidance. The whole reduction
therefore comes out of the system prompt, which keeps the prefix saving modest.
Caching removes the bulk of what is left.

That is ~7.8k input tokens per call with *zero* host tools bound. Fourteen calls
reaches 100k. A workspace binding 30-40 connector/MCP tools (~1.5k chars of
schema each) roughly triples the prefix. The archmax harness addresses this in three ways: a
smaller prefix, a cached prefix, and reporting so you can see both.

These numbers are upstream-sensitive. A Deep Agents or LangChain release that
rewords a built-in's schema moves them. Real numbers come from `model-usage`
events on an actual run, which report the provider's exact token counts.

## What the model reads, in order

One system prompt, layered. Every layer is either read through the backend or
rendered from something the runtime enforces:

1. `AGENTS.md`: the workspace's persona.
2. The consumer's `systemPrompt` option.
3. The platform prompt: how to move, which tools are the runtime's. It ships in the package; a
   workspace may override it with `.platform/system/GRAPH_STATE.md`. A plain agent has no
   platform layer, and a sub-workflow's child reads it without the step that names the session.
4. Workspace zones, rendered from the resolved mount table.
5. The workflow header: the spec's `title` and `instructions`, and **no state of the graph**
   unless `settings.wholeGraph` adds the workflow map.
6. `WORKFLOW.md`: the prose addendum, HTML comments stripped.
7. Middleware tool guidance: the `write_todos` section from LangChain's todo middleware, and on a
   plain agent Deep Agents' skills section. Deep Agents 1.13 appends no guidance for its file tools.
8. The volatile "Current state" block, per model call: the current date and
   time, then the active state's instructions, skills, variables, argument
   constraints, **its own outgoing transitions**, and the session's trigger
   signature.

Layers 1-6 are handed to Deep Agents as `{ prefix, base: null }`. Its own base
prompt ("You are a Deep Agent…", ~1,700 characters) is dropped: it is generic
assistant guidance that contradicts layer 3. Layers 1-7 are the static prefix,
byte-identical for the whole session, and the first block of the system message.
Layer 8 is a block of its own after it.

**A model with a Deep Agents harness profile gets a suffix after layer 6.** Deep Agents keeps
prompt suffixes for a few model ids (three Claude models and the `gpt-5.x-codex` family) and
appends the matching one even with `base: null`. `createDeepAgent` takes no per-agent opt-out. It
looks the profile up from the client's provider and its `model_name` or `modelName`. A LangChain
`ConfigurableModel` (`initChatModel`) is matched, but a `ChatOpenAI` instance sets only `model`,
so the env-configured model never is.

**The clock lives in layer 8, and is rounded.** Every model call opens with
`Current date and time: 2026-09-10 14:30 UTC (Thursday), rounded down to the
nearest 10 minutes — it can be that much behind.`. The host's IANA zone and its
local time follow when that zone is not UTC. Two things there are deliberate:

- **Layer 8 carries it.** A timestamp in the cacheable prefix would differ
  on every call and cost the cache of every layer behind it.
- **A ten-minute bucket.** "Volatile" has a price of its own. The provider's
  cache key is a *prefix*, and the session's messages are cached behind it:
  the harness, LangChain's Anthropic and Bedrock caching middlewares, and
  LiteLLM's `enable_anthropic_prompt_caching` all put a breakpoint on the last
  message. So a system block that differs between two calls re-prices the whole
  transcript behind it, not just its own ~40 tokens.

  Quantising the clock makes the line byte-identical across every model call of a
  turn shorter than the bucket. It usually holds across two turns as well, close
  enough for the previous turn's cache to still be warm (the default TTL is 5m).
  What it gives up is precision the prompt can spare: a date, a weekday and the
  time to ten minutes are what date arithmetic runs on. A state that needs the
  exact instant can read it in the sandbox.

A parked run reads the clock too. The handoff message is written now, and "now"
may be days after the run started.

A pinned clock (the [`clock` option](/reference/public-api/#clock-pinning-the-date)
or a case's `clock:` key) replaces the instant and leaves out the local time. Its
line is the same on every call and every turn, so it never costs the cache.

**The graph is disclosed per state, not per workflow.** Listing every state in
the cached prefix would make it grow with the graph, while the agent can act on
exactly one state's edges. So layer 5 is a function of the workflow header alone. A one-state and a
fifty-state workflow with the same `title` and `instructions` produce
byte-identical prefixes. What the agent is told about the graph is the active
state's outgoing edges, in layer 8, so the per-call graph cost scales with that
state's out-degree.

That also leaves a prompt injection no map of the workflow to steer with.

**The workflow map is the one opt-in exception.** A workflow that declares
`settings: { wholeGraph: true }` adds every state to layer 5, so the agent can plan
its route (see [the workflow map](/guides/workflow-machine/#the-workflow-map)). The
map is a function of the spec, so the prefix is still the same on every call of a
session and caches with it. A cold cache pays for the map once per session, and
every other call pays the provider's cached rate. The map grows with the state
count and with the length of each `summary` and edge description.

## One rendering

There is **one** model-facing payload. The reductions below are unconditional.
The only spec setting that changes the rendering is `settings.wholeGraph`, which adds
the workflow map to layer 5 and changes nothing else.

What the rendering does:

- **The graph stays out of the static prompt** unless the workflow map is on.
  The rendered header carries the workflow's `title` and root `instructions`. A state's own `instructions`,
  edges and markers arrive per turn while it is active. Each state's
  guidance is billed once, for the turns where it applies.
- **`task` is withheld** in every state of every assembly, and nothing grants it.
  Grading is a [grader state](/guides/automated-states/) and delegating work is a
  sub-workflow, so no state has a use for it. Its schema is ~1,900 characters, and no
  state ever sends it.
- **HTML comments are stripped from the prose addendum.** `WORKFLOW.md` can
  therefore hold diagrams and rationale for whoever opens the file, without
  charging every model call for them.
- **A sub-workflow's child starts on its work.** Its prompt does not ask it to
  name its session, and its opening message carries the values of its scalar
  inputs. A one-state child spends no model call on a title nothing lists, and
  none reading inputs its caller already held. See
  [what the child's model reads](/guides/sub-workflows/#what-the-childs-model-reads).

The reduction leaves the workflow's top-level `instructions` in place. Those are
standing direction for the whole session, so they sit in the static, cacheable
prefix: paid in full once per session, then at cache-read rates.

A state's `instructions` apply to one turn, so they are injected per turn and
stay out of the static section.

### Authoring for a small prefix

- Put behavior guidance in the state's `instructions`. It is sent only while that
  state is active.
- Put workflow-wide conventions in the workflow's top-level `instructions`, where
  they are sent once in the cached prefix. The same paragraph pasted into every
  state is paid for per turn.
- Write each transition's `description` for a reader standing in the *source*
  state. It is all the agent knows about where an edge leads, and it is sent on
  every call in that state. Say *when* to take the edge ("Refunds over $50") in
  one line. A state's single edge into another agent state needs none: leave it
  out rather than writing "Proceed".
- A state's `summary` and `title` stay out of every model call and cost nothing.
  They are labels for people and hosts, so write them for whoever opens the spec.
  With the workflow map on, `summary` is the state's line in the cached prefix:
  one short line, written for the agent.
- Splitting one broad state into several narrow ones does not widen the prefix.
  The cost is what each state's own block carries while that state is active.
- Keep prose non-derivable. Anything the spec already says is re-sent on every
  model call for no added value. Put reader-facing material in an HTML comment.

### Keeping the transcript small

The prefix is only half of it. Everything a turn does is re-sent on every later
model call of that turn.

- **Do multi-call work in `archmax_eval`.** Its `tools.*` calls are governed
  identically. Only the last expression and the console output come back, so a
  loop over 50 records puts one result in the transcript instead of 50. The
  platform prompt instructs this by default.
- **Quote a stored value with `${{name}}`** in a tool argument. The substitution
  happens after the model writes, so the transcript keeps the reference and the
  tool gets the value.

### A long session

A session's conversation is sent again on every model call until Deep Agents summarises its older
part: at 85% of the model's input limit where LangChain knows the model, and at 170,000 estimated
tokens where it does not, which is the case for a gateway's own model names.

- **The summariser is Deep Agents' own.** The summary opens the conversation the model is shown,
  and the messages it covers are appended to `conversation_history/` in the session, where the
  agent can read them. The stored conversation stays whole: `sessions.messageCount` and
  `archmax_get_history` return every message.
- **The summary's model call is reported.** Deep Agents makes it on the workflow's model, around the
  state's own call. It arrives as a `model-usage` event of its own, flagged `auxiliary: true`, and
  counts in the session's `usage`. See [which calls are reported](#which-calls-are-reported).

### Measuring what you spend

Read the `model-usage` events on a real run. They carry the provider's own exact
token counts, per turn, with `costUsd` when pricing is configured. See
[reading tokens and cost](#reading-tokens-and-cost).

## Prompt caching

Every model call is cached where the model has a cache to use, with nothing to configure. The
harness keeps the prompt cacheable: the system message is two content blocks. The **static**
block (persona, platform prompt, rendered workflow header, upstream guidance) is byte-identical
for the whole session. The **volatile** block holds the active state's section and the clock.

| Model | Who caches |
| --- | --- |
| OpenAI, DeepSeek, Gemini | The provider, by prefix, on its own. The stable prefix already serves it. |
| Claude behind an OpenAI-compatible endpoint (LiteLLM, OpenRouter), over chat completions | The harness. It marks the static block, the call's last message and the message that opened the turn with Anthropic's `cache_control` (5-minute lifetime). |
| Claude behind LiteLLM, over the Responses API | LiteLLM's `enable_anthropic_prompt_caching` (see [Behind LiteLLM](/reference/configuration/#behind-litellm)). LangChain drops `cache_control` from a Responses request, so the harness marks nothing there. |
| `ChatAnthropic`, `ChatBedrockConverse` passed to `createAgent` | LangChain's caching middleware, which `createDeepAgent` installs for these two clients (5-minute lifetime). |

Over chat completions the harness sends every user and tool message as content blocks, so a
message is sent the same way whether a call marks it or not. A host's middleware that marks a
request itself keeps its own markers: the harness adds none to a request that already carries
`cache_control`.

The harness's marker on the static block keeps the tools and that block cached when the
volatile block changes. The others mark the last system block, which is the volatile block:
calls within one state, where it holds still, read the cache, and the first call after it
changes writes the system prefix and the messages again.

To confirm caching works, watch `cacheReadTokens` on the `model-usage` events: it
rises from the second call of a turn on. If it stays at zero, nothing is cached.
See [reading tokens and cost](#reading-tokens-and-cost).

### Where caching misses

Tool definitions sit at the front of the cached prefix, and per-state disclosure
changes the tool list. So **entering a new state invalidates the cache**.

The volatile block sits before the session's messages. Where the messages are cached, a call whose
block changed writes them again: the next ten-minute clock bucket, a variable set, or a follow-up
landing in the terminal state the run finished in, which adds its `archmax_reset` directive.

That is deliberate. The dominant cost is the several model calls *within* a turn,
where the tool set is constant, and governance-derived disclosure is worth more
than the boundary miss would save.

## Reading tokens and cost

Token counts come from the provider (LangChain's `usage_metadata`), including how
many input tokens were served from cache. They arrive as one `model-usage` event
per model call, carrying:

- `state` and `model`
- `inputTokens`, `outputTokens`
- `cacheReadTokens`, `cacheCreationTokens`
- `costUsd`, when pricing is configured
- `auxiliary: true`, on a call that is not the state's own

`inputTokens` is the **total** input count, and `cacheReadTokens` and
`cacheCreationTokens` break it down. Subtract both from `inputTokens` and you
have the part billed at the full input rate, which is the figure the table at the
end of this page carries.

On a cached Claude session that part is close to zero. Every call marks its last message for
the cache, so almost every input token is either read from the cache or written to it, and only
the few after the last mark are billed at the full input rate. Anthropic's own usage reports the
same split.

The cache counts are read wherever the endpoint put them. LangChain maps the common ones into
`usage_metadata`; a gateway's own key is read from the raw usage the answer carries:
OpenRouter's `prompt_tokens_details.cache_write_tokens`, LiteLLM's
`prompt_tokens_details.cache_creation_tokens` and `cache_creation_input_tokens`, and the
Responses API's `input_tokens_details`.

An answer that reports no tokens has no `costUsd`, priced or not. Every call sends a prompt, so
an answer counting none reported nothing: typically an endpoint that leaves usage out of its
stream. Its event carries zero counts, so the call is still seen, and nothing claims it was free.

### Which calls are reported

Every model call LangChain makes during a session's turn, whoever makes it.

- **A state's own call**, an agent's or a grader's, is read from the message it returns.
- **A call made around it** is read where LangChain reports the call to the turn's callbacks. Its
  answer is no message of the session, so nothing else could read it. Deep Agents' summary of the
  older conversation is the one every session can make. A middleware or a tool of yours that calls
  a chat model through LangChain is reported the same way. Such an event carries `auxiliary: true`
  and the state it was made in, is priced by the same table, and falls back to the workflow's model
  when its answer names none.

An auxiliary call is reported by the model step that follows it, ahead of that step's own call, and
that step adds it to the session's `usage`. One that no model step follows, because the call it was
made for failed, is reported when the turn ends, and the session's stored total leaves it out.

A host that counts answers, to notice a model that reports no usage, skips the events flagged
`auxiliary`: they answer nothing a person reads.

A plain agent reports no usage events at all. A call made outside LangChain, such as a tool that
calls a provider's HTTP API directly, is not seen.

There is deliberately no "run finished" event to wait for. Your `invoke`
returning *is* the end of the session, and that is where you read the totals. The
supported way to aggregate them is `createUsageTracker()`:

```ts
import { createAgent, createUsageTracker } from "@archmax-ai/harness";

const usage = createUsageTracker({ onEvent: myOwnSubscriber }); // onEvent optional
const runtime = await createAgent({ onEvent: usage.handler });

await agent.invoke(input, { configurable: { thread_id: "t1" } });

console.log(usage.totals("t1"));
// { inputTokens: 20369, outputTokens: 287, cacheReadTokens: 18074,
//   cacheCreationTokens: 0, costUsd: 0.016612 }
console.log(usage.bySession());     // per-session totals for concurrent sessions
```

That cost is the `claude-sonnet` rates below applied to those counts, all per 1M:
`2,295 * $3 + 287 * $15 + 18,074 * $0.30`. The 2,295 is what is left of the input
once the cache reads come out of it.

A finished session's totals are also written to
`sessions/<sessionId>/artifacts/metadata.json` (`usage`), so cost survives the
process. `archmax run` and `archmax test` print a footer on stderr; `stdout` stays
the answer channel:

```
tokens     in 20,369 · out 287 · cache r 18,074/w 0 · $0.0166
```

### Pricing

Cost is **omitted, never guessed**: without prices you get token counts. Prices
are USD per 1M tokens.

The input rate applies to the input tokens the cache did **not** serve, and the
cache rates apply to the rest. A cached token is charged once, at its own rate.

| Variable | Description |
| --- | --- |
| `ARCHMAX_PRICE_INPUT` | Input rate |
| `ARCHMAX_PRICE_OUTPUT` | Output rate |
| `ARCHMAX_PRICE_CACHE_READ` | Cache-read rate (defaults to the input rate) |
| `ARCHMAX_PRICE_CACHE_WRITE` | Cache-write rate (defaults to the input rate) |

Or per model, which is what a multi-model deployment wants:

```ts
await createAgent({
  pricing: {
    "claude-sonnet": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    default: { input: 1, output: 2 },
  },
});
```

Lookup is exact model id, then the longest key that is a substring of the id (so
`claude-sonnet` prices `anthropic/claude-sonnet-4.6`), then `default`.

**Which id is looked up** is the one the response reported, then the one the
runtime asked the endpoint to run. The reported id leads deliberately: a proxy
may serve an alias, a fallback or a load-balanced deployment, and what it served
is the honest thing to price.

An OpenAI-compatible endpoint is free to omit the model from its response, and
many proxies do. The requested id carries the lookup then, so a table keyed by
real model ids prices a workload either way. With neither id in hand the lookup
falls to `default`.

Each `model-usage` event reports the id its call was priced against.

## What this adds up to

The same prompt against the bundled example, `anthropic/claude-sonnet-4.6` over
an OpenAI-compatible endpoint:

| | input tokens | served from cache | billed at full price |
| --- | --- | --- | --- |
| pre-reduction, caching off | 36,221 | 0 | 36,221 |
| reduced payload, caching on | 20,369 | 18,074 | **2,295** |

44% fewer input tokens, and 94% fewer input tokens at full price.

That run was measured while the todo surface was still an opt-in. It is now a
default tool, disclosed wherever a workflow grants it, so for a workflow without
`tools.allow_always` the reduced figure would be higher today. The composition
table above gives the current prefix.

The addition sits in the **static** block. After the first call of a session the
provider serves it from cache like the rest of the prefix.

## Turning caching off

Turn it off where it is turned on: LiteLLM's `enable_anthropic_prompt_caching`, or
the provider's own setting. A `ChatAnthropic` or `ChatBedrockConverse` model is
still cached by the middleware Deep Agents adds for it. What the kernel permits is
decided by the spec and the governance rules, so it reads the same with caching on
or off.

