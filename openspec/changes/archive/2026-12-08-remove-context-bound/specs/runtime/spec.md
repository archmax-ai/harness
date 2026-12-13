## REMOVED Requirements

### Requirement: A declared context bound configures summarisation and bounds the stored conversation

**Reason**: Its one host replaces the never-ending session it served with ordinary sessions; no
workflow declares a bound.

**Migration**: Remove `settings.context` from the workflow. Deep Agents summarises at its own
defaults and the stored conversation keeps every message; a host that indexed the conversation by
`droppedMessages` reads it as it is.
