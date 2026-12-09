## ADDED Requirements

### Requirement: Whole message checkpoints on request

With `messageCheckpoints: "whole"`, a governed and a plain agent SHALL declare the `messages` state
field themselves, with LangGraph's message reducer and an empty list as its initial value, in place
of Deep Agents' delta channel, so every checkpoint of a session carries the whole message list in
`channel_values.messages`. With `"delta"` or the option omitted, Deep Agents' own channel SHALL be
used, under which a checkpoint carries the list only at a snapshot and readers rebuild it through
the graph. Under either setting a session's first message SHALL be stored once, with an id. The
setting SHALL be a property of the checkpoint store: a session written as deltas and continued
under `"whole"` is not migrated.

#### Scenario: The newest checkpoint alone holds the conversation

- **WHEN** an agent assembled with `messageCheckpoints: "whole"` and a caller's checkpointer runs two
  turns of a session
- **THEN** the newest checkpoint's `channel_values.messages` holds both turns' messages and has the
  length `sessions.messageCount` reports

#### Scenario: The default is Deep Agents' own

- **WHEN** an agent is assembled without the option on Deep Agents 1.17 or later
- **THEN** a checkpoint between snapshots carries no message list, and `sessions.messageCount` still
  reports every message
