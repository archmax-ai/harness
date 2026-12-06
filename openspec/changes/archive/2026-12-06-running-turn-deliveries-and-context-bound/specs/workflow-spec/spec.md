## MODIFIED Requirements

### Requirement: Settings, tests, runtime and metadata

`settings` SHALL accept `model` (a non-empty model id every state of this workflow runs on),
`timeoutMs` (default 15000 ms for sandbox execution),
`memoryLimitBytes`, `maxPtcCalls` (integer at least 0, or `null`), `maxResultChars`,
`prompt_cache: { enabled?, ttl? }`, and `context: { limit, keep }`, the workflow's context bound:
both required, whole numbers of tokens, `limit` at least 10000 and `keep` positive, with no other
key; a `keep` not below `limit` SHALL be a document-level error at `settings.context.keep`. Omitted
fields take the runtime default, and an omitted `context` leaves summarisation at Deep Agents' own
defaults. `tests` SHALL
accept `maxConcurrency` (positive integer; a value above 1 is a document-level error because
cases run sequentially), `caseTimeoutMs`, and, under the key `judge: { model?, modelOptions? }`,
the model a case's `grade` assertion scores with, which `settings.model` SHALL NOT change and
which no grader state runs on. `runtime` SHALL accept `engine` and `version` (string or
number), preserved verbatim; omitted, the contract is `archmax-harness@3`, and a contract
outside the supported set (`archmax-harness@3` only) is a `validate` error and an assembly
failure. `metadata` SHALL be a loose mapping of host data, accepted at the spec root and on
every state: preserved on the parsed spec, never read by the runtime, never rendered into the
prompt, taking no part in governance, routing or validation, and excluded from the spec hash,
so a canvas edit mints no new spec version. Everywhere else the root stays strict, and there is
no `extensions` block.

#### Scenario: Unsupported runtime contract

- **WHEN** a spec declares `runtime: { engine: other-engine, version: "1" }`
- **THEN** `archmax validate` reports an unsupported contract naming the supported set, and
  assembly fails closed

#### Scenario: A retired contract version is refused

- **WHEN** a spec declares `runtime: { engine: archmax-harness, version: 2 }` or `version: 1`
- **THEN** `archmax validate` reports an unsupported contract naming `archmax-harness@3` as the
  supported set, and assembly fails closed; a spec with no `runtime` block resolves to
  `archmax-harness@3`

#### Scenario: A context bound holds its two numbers in order

- **WHEN** a spec declares `settings: { context: { limit: 20000, keep: 20000 } }`, or a `limit` of
  9999, or a third key under `context`
- **THEN** loading fails naming `settings.context.keep`, `settings.context.limit` or the unrecognized
  key respectively, and `settings: { context: { limit: 60000, keep: 15000 } }` loads

#### Scenario: No governance key hides in settings

- **WHEN** a spec declares `settings: { forbid_tools: [...] }`
- **THEN** loading fails naming the unrecognized key: tool and skill governance is declared only in
  the `tools` and `skills` blocks

#### Scenario: The workflow model and the grader's model are separate

- **WHEN** a spec declares `settings: { model: small-model }` and `tests: { judge: { model: judge-model } }`
- **THEN** the workflow's turns and its grader states run on `small-model`, and every case
  `grade` assertion is scored on `judge-model`

#### Scenario: Metadata is inert at every position

- **WHEN** a spec carries `metadata` at the root and on two states
- **THEN** it loads clean, every block survives on the parsed spec, the prompt carries none of
  them, and the spec hash equals that of the same spec without them

#### Scenario: Arbitrary contents accepted

- **WHEN** a `metadata` block carries nested mappings, arrays, numbers, booleans and strings
- **THEN** none of it is shape-checked and no diagnostic is produced
