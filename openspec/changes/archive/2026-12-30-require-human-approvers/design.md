## Context

Human-state rules are split between the schema (what cannot load) and lint (what loads but
`archmax validate` fails on). See proposal.md for the motivation. `approvers` is a list of free
strings the CLI prints; hosts read it from the spec and may hold decisions to it.

## Goals / Non-Goals

**Goals:** every human state says who decides, checked before a workflow ships; a skill an author
can follow to the right state type without knowing the harness.

**Non-Goals:**

- Checking at run time who decided. `decide()` carries no identity, and only the host knows its
  people.
- Detecting a disguised human step in an agent state's prose. That is a judgment about wording, so
  it belongs in the skill, not in lint.

## Decisions

- **A lint error, not a schema error.** A load error would stop deployed workflows, parked sessions
  waiting on a decision included, on an SDK upgrade. Lint is where the other human-state rules are,
  and `validate` fails on it all the same. *Rejected:* a warning, which authors and agents leave
  standing.
- **At least one entry that is not blank.** An empty list and `[""]` name nobody, exactly like an
  absent key, so all three get the same error at `states.<slug>.approvers`. What an entry means
  stays the host's: no format is imposed.
- **The skill decides by who is listening, not by trigger id.** The harness does not know which
  triggers are chats. The question an author can answer is whether the person who must act is the
  one the session is talking to. If so, the agent state asks and waits with `archmax_wait`.
  Otherwise the step is a human state. A workflow entered both ways follows the stricter reading.
- **The skill tells the author to ask for the approvers.** A host may let only the named people
  decide, so an invented address would leave a session parked with nobody able to move it.
- **Trimming keeps the surface.** The `documentation` spec lists what the skill must teach; every
  item stays. What goes is explanation of general concepts, the same rule told in two files, and
  rows that repeat a diagnostic whose message already names the fix.

## Risks / Trade-offs

- Workflows without `approvers` start to fail `validate` in CI → the message names the key and the
  changelog says what to add; nothing changes at run time.
- A host that reads an empty list as "anyone may decide" has no spelling for that in a valid spec
  any more → it lists the people, or defines an entry of its own that means everyone.
- A leaner skill could drop a fact authors rely on → the rewrite is checked item by item against the
  `documentation` spec, and the skeleton is validated in a test.
