## Context

`modelId` in `spec-schema.ts` refuses an object, so that no endpoint or credential ends up in a
workflow. The model of a state is resolved once per composition (`resolveStateModels`), and one
pricing table serves the whole assembly. See proposal.md for the motivation.

## Goals / Non-Goals

**Goals:** a workflow or a state can name a model of any connection its host holds, with its
reasoning effort, and each call is priced by the connection it went through.

**Non-Goals:**

- Endpoints, credentials or sampling in a spec.
- Resolving or checking a connection in the SDK. Only the host knows its connections.
- A connection for the case judge: `tests.judge` configures the env-built model and is unchanged.

## Decisions

- **A mapping beside the string, under the same key.** The string stays the common form and every
  spec keeps its hash. *Rejected:* a prefix in the id (`anthropic/claude…`), because providers such
  as OpenRouter already use slashes in their ids; and a sibling key `modelConnection`, because three
  keys for one choice could disagree between a state and the root.
- **The more specific declaration replaces the other whole.** A state's `model` never merges with
  `settings.model`: an id from one and a connection from the other would name a model nobody chose.
- **What a mapping leaves out is the host's to fill.** The SDK passes the declaration on as
  written. The env-built model keeps its configured reasoning effort unless one is declared.
- **A fourth factory argument.** Widening `requested` to a union would break every factory that
  passes it to a provider client. The id stays where it is, and the declaration comes after it.
- **A warning when nobody can honour a connection.** The env-built model has one endpoint, so the
  id runs there and one warning names the connection. Failing would make a workspace written for a
  host impossible to run from the CLI.
- **Pricing as a function.** A table keyed by model id cannot hold two prices for one id. The
  function is called once per distinct declaration and composition, with nothing for the
  assembly's own model, and returns a table of the shape `pricing` already takes.
- **One model per distinct declaration.** The memo key is id, connection and effort together.

## Risks / Trade-offs

- A factory that ignores the fourth argument runs a declared connection's id on its own endpoint →
  the same rule as for an ignored id; the host decides, and the public API page says so.
- The summary of a long conversation runs on the workflow's own model, whatever the state →
  unchanged, and priced as that model.
