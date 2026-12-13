## Context

2.5.0 added a context bound so a never-ending session could keep its conversation, and its stored
copy, small. The bound passed two numbers to Deep Agents' summarisation middleware and, at the two
points where a session takes input, dropped what a summary covered from the stored list, rewriting
Deep Agents' `_summarizationEvent` cutoff to zero.

## Goals / Non-Goals

**Goals:** remove the key, the drop and the counter without touching anything else 2.5.0 added.

**Non-Goals:** changing Deep Agents' summarisation or its defaults; removing the usage meter, which
reports any call made around a state's own, a summary at the default trigger included.

## Decisions

- **Remove, do not deprecate.** The key is two days old and its one host never shipped it, so it is
  removed outright and a declaring workflow fails to load as for any unknown key. A deprecation
  period would keep the private-record write alive for no reader.
- **The metering test keeps a real summary.** It used the bound to make Deep Agents summarise after
  a few turns. Its scripted model now declares `profile.maxInputTokens`, so Deep Agents' own default
  (85% of the model's input limit) fires at the same point. The test still exercises the default
  middleware, which is what a host gets.

## Risks / Trade-offs

- A workflow written against 2.5.0 that declares `settings.context` fails to load on 2.6.0 → the
  load error names the key; the changelog says it is removed.
