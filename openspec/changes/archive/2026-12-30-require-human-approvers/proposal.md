## Why

Workflows get designed in which a person's step is not a human state: an agent state asks for an
approval in its reply, or says that a person will follow up. In a chat someone is there to answer.
In a session a trigger started nobody reads the reply, so the question is lost and the session
completes as if the step had happened. The authoring skill never says how to represent a person's
step, and its own skeleton escalates to an agent state that promises a person.

Where a human state is declared, nothing makes it say who decides. `approvers` is optional, so a
session can park for a decision that is nobody's.

## What Changes

- **BREAKING** (validation only): `archmax validate` reports an error for a `type: human` state
  whose `approvers` is absent or names nobody. The spec still loads and runs, like every other
  human-state rule, so deployed workflows and parked sessions are unaffected.
- The authoring skill gains the rule that decides who acts in a state: every step a person takes is
  a human state, except an answer from the person the session is talking to. It names the wording
  that gives a missing human state away, and asks for the approvers instead of inventing them.
- The skill is cut to what is particular to the harness: general knowledge, repetition between its
  files and reference material the diagnostics already state are removed.
- The reference workspace's `escalation` becomes a human state, which it claimed to be.

`approvers` stays uninterpreted by the runtime. A decision carries a target and a comment, not a
person, so holding a decision to the named people is the host's.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflow-spec`: a human state must name who decides.
- `documentation`: what the skill teaches about a person's steps, and how lean it stays.

## Impact

- **Code:** `src/machine/lint-spec.ts`; the live-suite fixtures under `src/live/fixture/`.
- **Docs:** `reference/machine-spec.md`, `guides/workflow-machine.md`, `reference/glossary.md`,
  `reference/changelog.md` (2.12.0). `README.md` shows no human state and needs no change.
- **Authoring skill:** `SKILL.md` and every file under `references/`.
- **Examples:** `examples/customer-support/workflows/order-lookup/` (`workflow.yaml`, `WORKFLOW.md`).
- **Hosts:** `validateSpec` from `@archmax-ai/harness/spec` returns the new error, so an editor built
  on it flags human states without approvers.
