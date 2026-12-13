## Context

Usage is accounted in the hook after a model call, from the message the call returned
(`afterModel` in `src/workflow/middleware.ts`, and the grader's own in
`src/workflow/grader-state.ts`). That is exact for the state's own call and blind to every other:
Deep Agents' summarisation calls the model inside its `wrapModelCall`, keeps the summary text and
drops the answer that carried the usage.

## Decisions

### D-a: read where LangChain reports a call, not through a wrapped model

Three ways to see a call the runtime does not make were weighed.

- **A proxy model**, a chat model that wraps the host's and meters each call. It would have to pass
  through `bindTools`, `withStructuredOutput`, streaming, the model's `profile` and every
  provider's own surface, for each LangChain release. It also meters only the instance it wraps.
- **A handler on the model instance** (`model.callbacks`). It changes an object the host owns, and
  reports calls the host makes with that model outside any session.
- **A handler on the turn's callbacks.** LangChain hands the run's callbacks down to every nested
  call through its ambient config, which is how LangGraph's own `messages` stream sees every model
  call and why Deep Agents tags its summary call `nostream`. It is scoped to the turn, changes
  nothing the host owns, and sees every chat model, whichever instance.

The third is chosen. The handler sets `awaitHandlers`, so it runs in line with the call and reads
the session from the runtime's own ambient binding.

### D-b: the state's own call stays accounted from its message

Reading everything in the handler would be one path, but it would move the state's own accounting
off the message, and a host that invokes the compiled graph without the runner would report
nothing at all. So the handler reads only what nothing else does. What it passes by is marked with
an async-local flag set around the call (`accountedCall`).

### D-c: the mark is the last middleware

`wrapModelCall` hooks nest in array order. A mark set in the governance hook would cover every
middleware after it, a host's among them, and a model call one of those makes would be passed by
and lost. A middleware of its own, last in the array, covers the state's call and nothing else.
The failure mode of a wrong position is a call not reported, never one reported twice.

### D-d: the model step that follows reports and commits

The handler knows no workflow state, and only a hook can write the checkpointed `usage` channel.
So it holds what it read, per session, and the `afterModel` hook takes it: it emits the events with
the state it is in and adds them to the total in the same update as the state's own call. A
summary is made before the call it serves, so the order of the events is the order of the calls.

What is still held when a turn ends is reported by the runner, so no call goes unreported. It is
not added to the stored total: nothing can write the channel there without disturbing a park, and
the failed step's own call is not in it either.

### D-e: a flag, not a role

The runtime cannot tell a summary from any other call a middleware makes. It can tell a state's own
call from the rest, so the event says exactly that: `auxiliary: true`.

## Risks

- **A host tool that calls a chat model through LangChain is now metered.** A host that already
  reported such a call by other means would count it twice. None is known; the docs say it.
- **A call made outside LangChain is not seen**, as before.
