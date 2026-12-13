## Context

`WorkflowMiddleware` owns a `beforeModel` hook and an `afterModel` hook that may jump to the model.
A delivery into a park is applied by `applyDelivery` in `src/workflow/parks.ts`. Deep Agents installs
`SummarizationMiddleware` by default and substitutes a caller's middleware of the same name
(`mergeMiddlewareStack`). A middleware hook is handed only the state its own schema declares. Read
at `langchain` 1.6.10, `@langchain/langgraph` 1.7.7 and `deepagents` 1.17.1.

## Decisions

### D-a. A pull in the hooks the harness already has

LangGraph applies input once per run; `updateState` during a run writes a checkpoint the running
loop never reads. LangChain's hook before a model call may be async and what it returns is merged
through the reducers, so messages it returns are read by the call that follows. Deep Agents uses
exactly this for its background sub-agent tasks. So `deliveries.take` is called from
`beforeModel`, and from `afterModel` where a turn would settle `completed`, with `jumpTo: "model"`
when something was applied. A jump to the model skips `beforeModel`, which is why the second site
exists and why a park's resume is followed by a take only at the next model call or the turn's end.

Not chosen: a queue or a timer in the harness (the host owns both); a take at the park site
(`suspendIfParked` re-executes on resume, and a take ahead of `interrupt()` could swallow it).

### D-b. One function applies a delivery, wherever it arrives

`applyDelivery` is split into `deliveryUpdate`, which commits what every delivery commits, and the
park's own fields. `takeDeliveries` folds several updates into one: messages concatenated, variables
merged with the later winning, trail steps concatenated, the last trigger in force. `deliver`'s
validation moved into `normalizeDelivery`, which both paths call, so the two refuse the same things.

### D-c. Exactly once by a mark in the checkpoint

`deliveredThrough` is written in the same update as the deliveries. A host hands over everything it
still holds and the runtime skips what is at or below the mark, so a worker lost between the apply
and its report costs nothing. An entry the runtime cannot apply is warned about and counted as
taken: it would be refused the same way every time, and an entry that stays pending forever would be
offered before every model call.

### D-d. The bound configures Deep Agents; the harness only shortens what is stored

LangChain's own summarisation middleware rewrites the list before a model call, replaces the
conversation with an error text when its summary call fails and does not recover from an overflow.
Deep Agents' is the robust one and stays; `boundSummarization` passes it the workflow's two numbers
and, because a caller's trigger disables its default truncation of old tool arguments, the
message-counted truncation it uses for a model it has no profile of.

Its record `_summarizationEvent.cutoffIndex` says where the summary ends in the stored list.
`dropSummarized` replaces the list with the messages from there on and sets the cutoff to zero,
which Deep Agents' arithmetic continues from (`previous + cutoff - 1`). It runs where a session
takes input, the turn boundary and a park's resume, and nowhere else: no model call is under way,
and the turn anchor (the id of the last message before the input) is always among the messages
kept, so a turn's reply is read correctly. The two middleware that drop extend their state schema
with the record's key so that their hooks are handed it; the channel stays Deep Agents' own, which
is declared first. `upstream-additions.test.ts` pins the record's key and shape.

Not chosen: a summariser of the harness's own; LangChain's middleware; a summary prompt, a
rotation of the history file or a summarisation event, each of which can follow when needed.

### D-e. Whole checkpoints by declaring the field

`createDeepAgent` uses the caller's `messages` field when the caller's state schema declares one.
`wholeMessagesField` is LangGraph's message reducer on a zod field that carries its own default: a
reducer channel with no initial value stores its first write raw, and Deep Agents' copy of zod does
not see the registry's default, so without it a session's first message was stored without an id
and duplicated by the first hook that handed state back.

## Risks

- **The summary's model call is not measured.** Deep Agents makes it inside its hook; the runtime
  reads usage from the agent's own messages. The gap exists whenever a session is summarised and a
  bound makes it more frequent. Documented, not solved here.
- **Private upstream state.** The drop reads and writes `_summarizationEvent`. The pin test fails
  on an upgrade that changes it, before a session is affected.
- **A delivered value over 400 characters leaves the transcript.** A state that read it from the
  note reads it with `archmax_get_variables`, as the note says.
