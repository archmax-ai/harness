## ADDED Requirements

### Requirement: A running turn takes the host's pending deliveries

Where the assembly was given `deliveries: { take(sessionId) }`, the runtime SHALL call `take` with
the session's id before each model call of an agent state, after the checks that end a raised
session, serve a park and spend a reply-only turn, and once more where a turn is about to settle
`completed` in an agent state, after a pending failure has routed and before the `returns` check. It
SHALL NOT call `take` in a grader or code state, on a reply-only turn, for a child session, or while
the last assistant message has tool calls still unanswered. `take` answers with the session's
pending deliveries: each a delivery as `deliver` takes it plus `sequence`, a positive whole number of
the host's own. The runtime SHALL apply the entries whose `sequence` is above the session's
`deliveredThrough`, in ascending order of `sequence`, each through the function a delivery into a
park is applied by: locked seeds, the delivered id as the current trigger, a `trigger` trail step,
the `[event]` note (worded as an arrival while the agent was working in the state), the person's
message, and a `delivered` event carrying `sequence` and `during: "turn"`. It SHALL touch no park
record, no park count and no position, and SHALL record the highest `sequence` it reached as
`deliveredThrough` in the same update. An entry at or below `deliveredThrough`, a second entry
carrying a sequence already seen, and an entry without a positive whole `sequence` SHALL be skipped.
An entry `deliver` would refuse (no trigger id, an unaddressable variable name) SHALL be reported as
a `warning` event and counted as taken. A delivery applied where the turn was about to complete SHALL
continue the turn with another model call; where only refused entries were taken the turn SHALL
complete and keep the mark. A `take` that throws SHALL be reported as a `warning` event and read as
empty. `deliveredThrough` SHALL be readable on `Outcome` and on `SessionSummary` once it is above
zero. The runtime SHALL hold no queue of its own and schedule nothing. Without `deliveries`, nothing
is taken and nothing else changes.

#### Scenario: A delivery arrives between two model calls

- **WHEN** a turn's first model call issues a tool call, and `take` then answers
  `{ sequence: 1, trigger: { id: "email" }, variables: { subject: "mail 1" }, message: "Where is ORD-1?" }`
- **THEN** the second model call reads an `[event]` note naming `email` and `subject`, then the human
  message, `subject` and `trigger` are locked variables, `delivered` carries `sequence: 1` and
  `during: "turn"`, and the outcome's `deliveredThrough` is `1`

#### Scenario: Several are applied in the host's order

- **WHEN** `take` answers three entries numbered 3, 1 and 2 before a model call
- **THEN** three `[event]` notes and three `delivered` events follow in the order 1, 2, 3, a variable
  they all carry holds the third's value, and `deliveredThrough` is `3`

#### Scenario: A delivery handed over twice lands once

- **WHEN** a session with `deliveredThrough: 1` is continued by a newly assembled agent, and `take`
  answers the entries numbered 1 and 2
- **THEN** only the second is applied

#### Scenario: A delivery continues a turn that was about to complete

- **WHEN** the model finishes with no tool call in an agent state and `take` then answers a new entry
- **THEN** the turn makes one more model call that reads the arrival, one `Outcome` is returned, and
  its `reply` holds what the agent said before and after

#### Scenario: Automated states, reply-only turns and child sessions take none

- **WHEN** a session runs through a code state and a grader state, a parked session is replied to,
  or a state calls a sub-workflow
- **THEN** `take` is called for none of the automated states, not for the reply-only turn, and never
  with the child session's id

#### Scenario: A host that fails to answer does not fail the turn

- **WHEN** `take` throws
- **THEN** a `warning` event names the failure and the turn completes as it would have

### Requirement: A declared context bound configures summarisation and bounds the stored conversation

Where a workflow declares `settings.context: { limit, keep }`, assembly SHALL add Deep Agents' own
summarisation middleware, configured with `trigger: { type: "tokens", value: limit }`,
`keep: { type: "tokens", value: keep }`, old tool arguments truncated past twenty messages with the
newest twenty kept, and the backend the agent is given, so that it takes the place of Deep Agents'
default of the same name. The harness SHALL implement no summariser of its own. Where a bound is
declared, the update that opens a turn and the update that applies a resume SHALL, when Deep Agents'
`_summarizationEvent` records a cutoff above zero, replace the stored message list with the messages
from that cutoff on followed by whatever the update appends, set the record's cutoff to zero, and add
the number of messages removed to `droppedMessages`. The stored list SHALL NOT be shortened at any
other point, so the turn in which a summary was written keeps every message and its `reply` is
complete. `droppedMessages` SHALL be readable on `SessionSummary` once it is above zero. A workflow
that declares no bound SHALL be assembled without that middleware of its own and SHALL keep every
message.

#### Scenario: Summarised at the declared limit

- **WHEN** a workflow declares `settings.context: { limit: 10000, keep: 2000 }` and a session's
  conversation passes 10,000 estimated tokens on a model whose own limit is far higher
- **THEN** Deep Agents summarises the older conversation, and the model call is shown the summary
  first and none of the oldest messages

#### Scenario: The next input drops what the summary covers

- **WHEN** a turn in which a summary was written has ended and the session is sent another message
- **THEN** during the first turn the stored conversation held every message, and after the second it
  begins at the summary's cutoff, `droppedMessages` is the number removed, the model is still shown
  the summary first, and the second turn's `reply` is what the agent said in that turn

#### Scenario: A resume drops as a new turn does

- **WHEN** a session that only parks with `archmax_wait` and is delivered to is summarised during one
  resume, and is delivered to again
- **THEN** the second delivery's update drops what the summary covers and the arrival's note, the
  person's message and the reply follow the messages kept

#### Scenario: No bound, no change

- **WHEN** a workflow declares no `settings.context`
- **THEN** no summary is written below Deep Agents' own defaults, every message stays stored and
  `droppedMessages` is absent

## MODIFIED Requirements

### Requirement: `archmax_wait` parks the session in place

The runtime SHALL expose `archmax_wait({ reason, until? })` in every agent and human state, terminal
states included, rejecting an empty `reason`; no automated state offers it, since an automated
state cannot park. A wait SHALL commit a `pendingInput` record (state, `title` when declared,
reason, `parkedAt`, `resumeAt` when declared), set `status: awaiting_input`, increment the state's
park count, emit `parked` with `awaiting: "input"`, the reason and the call's `callId`, and tell the
model to stop; the position SHALL be unchanged and no transition committed. `until` SHALL be a
relative duration (`<integer><ms|s|m|h|d>`) or an ISO-8601 instant, normalized to an absolute
`resumeAt` on the runtime's clock; an unparseable `until` SHALL reject the call naming the accepted
forms without parking. `resumeAt` SHALL be a hint for whoever schedules: the runtime holds no timer
and an earlier delivery resumes the park just the same. The relative form SHALL be read by one
function, exported as `parseWaitDuration` on `@archmax-ai/harness/spec`: it answers the span in
milliseconds, and `undefined` for anything the form does not read, a zero span included, so a host
reads a span in the same spelling.

#### Scenario: Wait parks the current state

- **WHEN** the agent in `clarify` calls `archmax_wait({ reason: "waiting for an order id", until: "1d" })`
- **THEN** the session parks with `clarify` as its position, no transition is recorded, and the
  record and `parked` event carry a `resumeAt` one day after `parkedAt`

#### Scenario: Unparseable due time refuses the park

- **WHEN** the agent passes `until: "tomorrow morning"`
- **THEN** the call is rejected naming the accepted forms and the session does not park

#### Scenario: An automated state cannot wait

- **WHEN** a code state's script reads `tools.archmax_wait`
- **THEN** the value is `undefined`, and the session cannot park in the code state

### Requirement: `deliver` resumes the parked state in place

`deliver(sessionId, { trigger: { id }, variables?, message? })` SHALL validate before the graph is touched:
parked `awaiting_input` (`SessionNotAwaitingInputError`), a non-empty trigger id
(`MissingDeliveryTriggerError`), valid variable names (`InvalidVariableNameError`); any trigger id is
accepted. A delivery SHALL NOT select an edge: it clears `pendingInput`, records the delivered id as
the current trigger (checkpoint and `trigger` variable), seeds the variables as locked host seeds
replacing a locked value of the same name (`title` excepted: never locked, skipped with a warning
when malformed), appends a `trigger` trail step, emits `delivered` with `during: "park"` and — when
variables were seeded — `variables-set` and `title-set`, appends an `[event]` runtime note naming the
trigger and its values, and continues the parked state. The note SHALL carry a delivered value whose
JSON is at most 400 characters; a longer one SHALL be named with its length and
`archmax_get_variables` in place of the value. `entryState` SHALL NOT change. A non-blank `message` SHALL be
appended as the person's own human message directly after the note, in the same update as the
arrival — emitting `park-message` inbound — so it can neither land on a session whose park is gone
(the delivery is refused first) nor be separated from the arrival by a crash between two writes. A
resume payload carrying a `trigger` SHALL be read as a delivery whether or not it carries a message;
only a payload with a message and no trigger is a reply.

#### Scenario: Delivery re-runs the parked state

- **WHEN** a session parked in `clarify` is delivered `{ trigger: { id: "email_reply" },
  variables: { reply_body: "It's ORD-1001." } }`
- **THEN** `pendingInput` is cleared, the position is still `clarify`, the transcript carries an
  `[event]` runtime note naming `email_reply` and `reply_body`, and `archmax_get_variables` returns
  `trigger: "email_reply"` and the delivered `reply_body`

#### Scenario: The person's message travels with the firing

- **WHEN** the same session is delivered `{ trigger: { id: "email_reply" }, message: "It's ORD-1001." }`
- **THEN** the transcript carries the `[event]` note and then a human message `It's ORD-1001.` that is
  not a runtime note, `park-message` inbound is emitted, and the resumed state answers it

#### Scenario: A long value is named, not carried

- **WHEN** a delivery carries `subject: "short"` and a `body` of 2,000 characters
- **THEN** the `[event]` note carries `subject="short"`, names `body` with its length and
  `archmax_get_variables`, and does not contain the body, which the session's variables hold in full
