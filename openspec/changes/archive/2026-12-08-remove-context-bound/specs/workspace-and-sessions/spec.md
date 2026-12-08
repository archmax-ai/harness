## MODIFIED Requirements

### Requirement: A model call made around a state's own is metered

The runtime SHALL attach one usage meter, a LangChain callback handler, to the callbacks of every
turn of a governed session, once however often a turn is entered through them. For every chat-model
call LangChain reports as ended during the turn, other than a call the runtime accounts for from the
message it returns (an agent state's own call and a grader's own call, see "Token accounting"), the
meter SHALL read the provider's usage by the rules of token accounting and hold it for the session.
The model step that follows SHALL emit one `model-usage` event for each held call, in the order the
calls were made and before the event of the state's own call, carrying `auxiliary: true`, the state
the session is in, the token counts, the `model` the call was priced against (the id its answer
reported, else the id of the workflow's own model) and `costUsd` when priced, and SHALL add each to
the session's `usage` channel in the same update. A call still held when a turn ends, because no
model step followed it, SHALL be emitted then with the state the turn ended in, and SHALL NOT be
added to the stored total. No call SHALL be reported twice: the mark around a state's own call is
the last of the agent's middleware, so it covers that call and nothing a middleware before it calls
of its own, and a child session's calls are read by the child's own meter, the caller's being left
out of the callbacks the child inherits. A `model-usage` event without `auxiliary` SHALL be a state's
own call. A plain agent's turns SHALL carry no meter.

#### Scenario: A summary of the older conversation is reported

- **WHEN** a session's conversation passes the point at which Deep Agents summarises by default,
  and Deep Agents summarises the older conversation before a state's model call, the summary call
  reporting usage
- **THEN** a `model-usage` event with `auxiliary: true` and the summary's counts precedes the event
  of the state's own call, both name the state, and `sessions.get(id).usage` and the turn's
  `Outcome.usage` hold the sum

#### Scenario: A call whose answer names no model is priced as the workflow's

- **WHEN** a summary's answer names no model, and the price table holds an entry for the id of the
  workflow's own model
- **THEN** the auxiliary event carries that id as `model` and a `costUsd` from that entry

#### Scenario: A host middleware's own model call is reported

- **WHEN** a middleware the host passed calls a chat model of its own before handing the request on,
  and that call reports usage and names its model
- **THEN** one `model-usage` event with `auxiliary: true`, those counts and that model precedes the
  event of the state's own call, and the session's `usage` holds both

#### Scenario: The call a summary was made for fails

- **WHEN** a summary call succeeds and the state's model call that follows throws, ending the turn
- **THEN** the summary's `model-usage` event, flagged `auxiliary`, is emitted as the turn ends, and a
  later turn of the session does not emit it again

#### Scenario: A call the runtime accounts for is reported once

- **WHEN** in one turn an agent state makes a model call, a grader makes one, and a child session
  the turn dispatched makes one, each reporting usage, and nothing is summarised
- **THEN** exactly three `model-usage` events are emitted, none of them `auxiliary`, the child's
  carrying the child's `sessionId`
