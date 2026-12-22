# workspace-and-sessions Specification

## Purpose

Define the agent's workspace at run time and the session that lives in it: the workspace root is
the executing session's folder in the consumer-chosen session store, authored content is mounted
read-only beside it at consumer-composed keys, and everything durable about a session — its
checkpoints, working files, offloaded context, artifacts, audit trail, variables and token usage —
is addressed per session without the session id appearing in any path the agent sees. It also
defines how a session persists across turns and processes, how it is listed, resolved, deleted and
seeded, and how the spec that governed it stays resolvable after `workflow.yaml` changes.

## Requirements

### Requirement: The workspace root is the session

The agent's workspace root SHALL be the executing session's folder in the configured session store,
served as the **default route** of the workspace composite (Deep Agents `CompositeBackend`), so that
every path outside a declared mount — including the fixed root paths Deep Agents writes for its own
offloaded context — lands in the session. While a turn is bound to a session (`AsyncLocalStorage`
around the turn runner's `invoke`), agent-visible paths SHALL resolve against that session's folder
with the session id required on no input path and stripped from every result path (`ls`, `glob`,
`grep`, `write`, `edit`). Two sessions writing the same relative path SHALL never see or overwrite
each other's file, and a session's folder SHALL be stable across its turns.

#### Scenario: Write and read back without the id

- **WHEN** the agent writes `scratchpad/notes.txt` during a turn and reads the same path in a later turn of the same session
- **THEN** it reads the content it wrote, and neither path carries the session id

#### Scenario: Concurrent sessions are isolated

- **WHEN** two sessions each write `scratchpad/answer.json`
- **THEN** each write lands under its own `<sessionId>/scratchpad/answer.json` in the store and neither session can read the other's

#### Scenario: Unmounted root path is session state

- **WHEN** a write targets a root path under no declared mount
- **THEN** it is served by the session store inside the executing session's folder, never by an authored backend

### Requirement: Paths are canonicalized before routing

The workspace router SHALL canonicalize every path before routing it: a leading slash added, `.` and empty (`//`) segments dropped, `..` applied against the accumulated path. Equivalent spellings (`./skills/x`, `//skills/x`, `skills/./x`) SHALL route to one mount. A path that resolves above the workspace root SHALL be refused with `WorkspacePathEscapeError` before any backend is consulted. A path holding a backslash, a control or format character, or whitespace at either end of a segment SHALL be refused with `WorkspacePathFormError`, the same spellings the kernel refuses as `tool.path-form`.

#### Scenario: Dot-prefixed authored path routes to its mount

- **WHEN** a component reads `./skills/refund-request/SKILL.md`
- **THEN** the read is served by the `skills/` mount, not the session folder

#### Scenario: Escaping path rejected

- **WHEN** a path canonicalizes to `../secrets`
- **THEN** the operation throws `WorkspacePathEscapeError` and no backend is consulted

### Requirement: Authored mounts are a consumer-composed route table

Authored content SHALL reach the agent only through the `workspace.mounts` route table the consumer composes — key to backend, or `{ backend, readOnly, governed, authoring, searchable }` — never through inspection of the workspace or a built-in list of directory names. A key ending in `/` SHALL be a **directory mount**, expressed as a composite route with its prefix stripped before delegation and re-applied to result paths; a key without a trailing slash (`/AGENTS.md`) SHALL be an **exact-path file mount**, routed by the workspace router so `AGENTS.md.bak` is not captured. Keys SHALL be normalized (one leading slash, collapsed separators) so equivalent spellings name one mount. A backend rooted at the mounted directory SHALL need no adaptation; the exported `mountSubtree(backend, prefix)` SHALL rebase one backend serving several mounts, mapping paths in both directions so results are never double-prefixed. Authored paths SHALL be addressed exactly as authors write them (`skills/order-data/assets/orders.json`).

A mount declared `governed: true` SHALL be visible to a state only where the spec's `mounts` lists enable it (see `governance`); a mount declared `authoring: true` SHALL be visible only where the state's own `authoring` key asks for it (see "A mount may be declared an authoring mount"); a mount declared neither SHALL be visible in every state, so a consumer that marks nothing composes exactly the workspace it composes today. The consumer owns which backend serves a mount, its write posture, whether it is governed and whether it is searchable; the spec owns which states enable it, and whether each of those states may write there. Neither SHALL be inferred from the other. `readOnly` SHALL be a **ceiling** rather than a default: a governed mount the consumer serves writable SHALL be written only by a workflow whose own grants ask `access: read_write` for it, a spec grant may narrow it to reads in a state (`access: read`), and no grant SHALL open one the consumer serves read-only.

A directory mount declared `searchable: false` SHALL be a mount the runtime never searches on its own initiative (see "Search dispatch honours a mount's search posture"); a mount not so declared SHALL be searchable, which is what every table without the flag resolves to. The resolved mount SHALL carry the posture, and the names of unsearchable directory mounts SHALL arrive as `MountPrefixes.unsearchable`. On a file mount the flag SHALL be ignored — a file is never searched as a tree — and the name SHALL NOT appear in `MountPrefixes.unsearchable`. Search posture SHALL NOT be a governance concern: the kernel, the listing redaction and `archmax validate` SHALL neither read it nor report on it.

When `mounts` is omitted on the default filesystem backend, the exported `defaultMounts(rootDir)` SHALL apply: `/skills/` and `/.platform/` as filesystem backends rooted at those directories, plus the `/AGENTS.md` file served from the root, none of them governed. It SHALL be a default value only — nothing classifies or validates against those names — and SHALL include no `/workflows/` mount. A conventional directory that does not exist SHALL NOT be an error. When `mounts` is omitted with a custom `backend`, nothing authored SHALL be served.

#### Scenario: Directory mount from a rooted backend

- **WHEN** a consumer mounts `"/skills/"` to a backend rooted at the workspace's `skills` directory and the agent lists `skills/`
- **THEN** every returned path appears once, as `skills/<entry>`, matching the path a subsequent read accepts

#### Scenario: Exact-path file mount

- **WHEN** the table contains `/AGENTS.md`
- **THEN** `AGENTS.md` is served from that mount and `AGENTS.md.bak` is not

#### Scenario: Several mounts from one backend

- **WHEN** a consumer mounts `"/skills/"` and `"/data/"` through `mountSubtree(backend, "skills")` and `mountSubtree(backend, "data")`
- **THEN** each mount serves its own subtree and result paths come back in workspace form

#### Scenario: A governed mount from the same backend

- **WHEN** a consumer mounts `"/reference/"` as `{ backend: mountSubtree(store, "reference"), governed: true }` beside an ungoverned `"/skills/"`
- **THEN** `reference` appears in the resolved `MountPrefixes.governed`, `skills` does not, and both are served by their backends where the spec enables them

#### Scenario: A governed writable mount the spec may narrow

- **WHEN** a consumer mounts `"/shared/"` as `{ backend, readOnly: false, governed: true }`
- **THEN** `shared` appears in both `MountPrefixes.writable` and `MountPrefixes.governed`, a workflow granting it `{ mount: shared, access: read_write }` may write there, one granting it only by name may not, and a state enabling it as `{ mount: shared, access: read }` may not

#### Scenario: An unsearchable mount is resolved

- **WHEN** a consumer mounts `"/contracts/"` as `{ backend, governed: true, searchable: false }` beside `"/skills/"`
- **THEN** `contracts` appears in `MountPrefixes.unsearchable` and in `MountPrefixes.governed`, `skills` appears in neither, and the resolved `contracts` mount carries `searchable: false`

#### Scenario: The flag is inert on a file mount

- **WHEN** a consumer mounts `"/AGENTS.md"` as `{ backend, searchable: false }`
- **THEN** assembly succeeds, `AGENTS.md` is served exactly as before, and `MountPrefixes.unsearchable` does not contain it

#### Scenario: Extending the default

- **WHEN** a consumer spreads `defaultMounts(rootDir)` and adds `"/templates/"`
- **THEN** the conventional mounts and `templates/` are all served

#### Scenario: Custom backend serves nothing by default

- **WHEN** `createAgent({ backend, workspace: { sessionStore } })` is called with no `mounts`
- **THEN** no authored path is served to the agent until the consumer mounts one

### Requirement: Read-only is enforced at the mount and diagnosed by the kernel

A mount SHALL be read-only unless declared `{ readOnly: false }`. A read-only mount SHALL itself refuse `write`, `edit` and `delete` with an error naming the path in workspace form (`data/logo.png`, not the route-relative `logo.png`), and SHALL refuse every file of an `uploadFiles` with `permission_denied` without delegating, so authored content cannot be modified even by a caller that bypasses governance; the kernel SHALL additionally block an agent tool call targeting a read-only mount with rule `zone.read-only`, naming `scratchpad/` as the writable alternative. `archmax validate` SHALL report a state `tools.allow` entry that would permit a write or a removal into a read-only mount, for every argument a tool declares as `write` or `remove`. A mount declared writable SHALL be classified as session state — governed by the active state's `tools.allow` — rather than as authored.

#### Scenario: Mount refuses a write independently of governance

- **WHEN** any component writes to a read-only mount's path directly through the workspace backend
- **THEN** the mount returns an error and no file behind it is created or modified

#### Scenario: Mount refuses an upload and a delete independently of governance

- **WHEN** any component uploads bytes to, or deletes, a read-only mount's path directly through the workspace backend
- **THEN** the upload answers `permission_denied` for that path, the delete answers an error naming
  the path as written, and no file behind it is created, modified or removed

#### Scenario: Agent write blocked by the kernel

- **WHEN** the agent calls `write_file` on `skills/refund-request/SKILL.md`
- **THEN** the call is blocked with rule `zone.read-only` and a message pointing at `scratchpad/`

#### Scenario: Writable mount still governed

- **WHEN** a state's `tools.allow` does not permit a path under a writable mount and the agent writes it
- **THEN** the call is blocked by per-state governance, not by the read-only rule

#### Scenario: Validator flags a contradictory allow entry

- **WHEN** a state's `tools.allow` declares a write whose path falls under a read-only mount
- **THEN** `archmax validate` reports the contradiction

### Requirement: Search dispatch honours a mount's search posture

The workspace router SHALL dispatch `grep` and `glob` by where the search is addressed, after the usual canonicalization. A search whose path is the root, an ancestor of a mount, a session path, or a path inside a **searchable** mount SHALL be served by a composite over the searchable directory routes only — the same default route, the same longest-prefix routing and the same prefix re-application as every other operation — so an unsearchable mount contributes neither matches nor an error to it. A search whose path is an **unsearchable** mount or a path inside it SHALL be delegated directly to that mount's backend with the route-relative path (`/` for the mount itself), and the backend's result SHALL be returned verbatim: matches and files re-prefixed into workspace form, an `{ error }` untouched, so the backend's own refusal reaches the caller. The routing mount of a search path SHALL be determined by longest prefix across every directory mount, so a searchable mount nested inside an unsearchable one is still searched, and vice versa. `ls`, `read`, `readRaw`, `write` and `edit` SHALL be unaffected: a listing of the root still shows an unsearchable mount, and its files read as before.

A `grep`'s match cap — the fourth argument, `maxCount`, which Deep Agents' `grep` tool passes as the call's `max_count` or its default of 1,000 — SHALL reach the backend of every route a search is served by: the session zone, a directory mount, a `mountSubtree` mount and a read-only mount alike. The total SHALL be capped and marked `truncated: true` when the cap is hit: by the composite on a search it serves, and by the router on a search delegated to an unsearchable mount, so a backend that ignores the cap still answers within it.

With no unsearchable mount in the table, the search composite SHALL be the routing composite itself, so every existing table behaves byte-identically. The behaviour SHALL hold for every caller of the workspace backend — a model's tool call (the session's agent's or a grader's), a sandbox script's `tools.*` bridge (an agent's `archmax_eval`/`archmax_run` script or a code state's script), and the runtime's own discovery — since all of them reach the router.

The model-facing prompt SHALL disclose the posture wherever it names the mount: the "Mounts available in this state" section for a governed unsearchable mount, and the static "Workspace zones" section for an ungoverned one, SHALL mark it browse-only — list and read it, do not search it — and SHALL be unchanged for a table with no unsearchable mount.

#### Scenario: A root-wide grep survives a refusing mount

- **WHEN** the table is `{ "/skills/": skills, "/contracts/": { backend: contracts, governed: true, searchable: false } }`, the `contracts` backend answers every `grep` with `{ error }`, and the agent greps `x` at `/`
- **THEN** the result carries the matches from the session zone and `skills/`, no error, and the `contracts` backend's `grep` is never called

#### Scenario: A root-wide glob survives a refusing mount

- **WHEN** the same table's `contracts` backend answers every `glob` with `{ error }` and the agent globs `**/*.md` at `/`
- **THEN** the result lists the session zone's and `skills/` files and the `contracts` backend's `glob` is never called

#### Scenario: A code state's script searches like the agent

- **WHEN** over the same table a code state's script calls `tools.grep({ pattern: "x", path: "/" })`
- **THEN** it receives the matches from the session zone and `skills/`, no error, and the `contracts` backend's `grep` is never called

#### Scenario: A grep addressed at the mount reaches its backend

- **WHEN** the agent greps `x` at `/contracts/`
- **THEN** the `contracts` backend receives `grep("x", "/")` and its `{ error }` is returned to the agent verbatim

#### Scenario: A glob inside the mount reaches its backend

- **WHEN** the agent globs `**/*.md` at `/contracts/2026`
- **THEN** the `contracts` backend receives `glob("**/*.md", "/2026")` and its `{ error }` is returned to the agent verbatim

#### Scenario: An addressed search that succeeds comes back in workspace form

- **WHEN** the `contracts` backend answers `grep("x", "/2026")` with a match at `/2026/a.md`
- **THEN** the agent's grep at `contracts/2026` returns that match at `contracts/2026/a.md`

#### Scenario: A grep's cap reaches every route

- **WHEN** the agent greps with `max_count: 2` over five matching lines in the session zone, on a directory mount, on a `mountSubtree` mount, and on an unsearchable mount whose backend ignores the cap
- **THEN** each search returns the first two matches and Deep Agents' note that the search stopped at the cap

#### Scenario: A search under its cap is whole

- **WHEN** the agent greps with `max_count: 5` over five matching lines
- **THEN** all five matches are returned and no truncation note is added

#### Scenario: The mount still lists and reads

- **WHEN** the agent lists `/` or reads `contracts/2026/a.md`
- **THEN** `contracts/` appears in the root listing and the read is served by the `contracts` backend as before

#### Scenario: An ancestor path skips the mount

- **WHEN** the table mounts `/catalogs/eu/` as `{ backend, searchable: false }` and the agent greps `x` at `/catalogs`
- **THEN** the search is served without calling the `eu` backend

#### Scenario: Longest prefix decides the routing mount

- **WHEN** the table mounts `/data/` as `{ backend: a, searchable: false }` and `/data/public/` as `{ backend: b }`, and the agent greps `x` at `data/public/reports`
- **THEN** backend `b` serves the search with path `/reports`, and backend `a` is not called

#### Scenario: Tables without the flag are unchanged

- **WHEN** no mount in the table declares `searchable: false`
- **THEN** `grep` and `glob` at every path produce the same result they produce today, including an error a searchable mount returns on a root-wide search

#### Scenario: The prompt marks an unsearchable mount

- **WHEN** a state enables the governed mount `contracts` declared `searchable: false`
- **THEN** its line in "Mounts available in this state" says the mount is browse-only, and a table without the flag renders the section exactly as before

### Requirement: Reserved root names fail assembly when shadowed

The session areas (`scratchpad`, `large_tool_results`, `conversation_history`, `checkpoints`, `artifacts`, `_specs`) and the authoring prefix (`workflows`) SHALL be reserved at the workspace root. The authoring prefix SHALL hold what the runtime reads through the authoring backend alone: each workflow's `workflow.yaml` and `WORKFLOW.md`, its code-state scripts under `workflows/<slug>/scripts/`, and its cases under `workflows/<slug>/tests/`. The agent's workspace composite SHALL have no route to it, so no model's tool call and no sandbox script's `tools.*` call reaches a spec, a code-state script or a case. A declared mount whose key names one of the reserved names — or whose first segment does — SHALL throw `MountCollisionError` at assembly, naming the collision. A writable mount served by the same backend as the authoring backend SHALL throw `AuthoringBackendExposedError`. The resolved `MountPrefixes` (`dirs`, `files`, `writable`, `governed`, `unsearchable`) SHALL be the single classification input shared by the router, the kernel, session operations and `validate`; a nested directory name in it SHALL be matched by longest prefix wherever a path is classified or a root name checked for reservation.

`subagents` SHALL NOT be reserved: no part of the runtime reads that prefix, so a workspace may mount a directory of that name as ordinary agent-visible content.

#### Scenario: Mount over a session area refused

- **WHEN** a consumer supplies a mount at `/scratchpad/`
- **THEN** assembly throws `MountCollisionError` and no agent is returned

#### Scenario: Mount over the authoring prefix refused

- **WHEN** a consumer supplies a mount at `/workflows/` or `/workflows/order-lookup/`
- **THEN** assembly throws `MountCollisionError` naming what that prefix holds: workflow specs, `WORKFLOW.md`, code-state scripts and cases

#### Scenario: A code state's script is not in the agent's workspace

- **WHEN** the workflow declares a code state with `script: scripts/check-refund.js`, and the agent lists `/` and reads `workflows/order-lookup/scripts/check-refund.js`
- **THEN** the listing holds no `workflows` entry, and the read is not served from the authoring backend

#### Scenario: A former prefix is mountable

- **WHEN** a consumer supplies a mount at `/subagents/`
- **THEN** assembly succeeds and the mount is served as ordinary authored content

#### Scenario: Writable mount over the authoring backend refused

- **WHEN** a mount is declared `{ backend: authoring, readOnly: false }` where `authoring` is the authoring backend
- **THEN** assembly throws `AuthoringBackendExposedError` naming the mount key

#### Scenario: A nested mount name reserves its prefix

- **WHEN** the table mounts `/catalogs/eu/` and a session id `catalogs` is requested
- **THEN** the id is refused as a reserved root name, as it would be for a single-segment mount

### Requirement: Session areas and their kernel rules

A session's folder SHALL contain exactly these runtime-owned areas, addressed by the agent without any prefix:

- `scratchpad/` — the one working area; read and write with a default file tool (the file tools, the file operations) that the active state is granted, or with one of the host's `essentialTools`, SHALL be permitted in every state by kernel rule `tool.scratchpad`, whatever the granting entry narrows; a file tool the state is not granted, and any other tool, SHALL need its state's grant there;
- `large_tool_results/`, `conversation_history/` — offload areas; reads and listings with a tool the scratchpad admits SHALL be permitted in every state by rule `tool.offload-read`, and agent writes or edits SHALL be blocked by rule `zone.runtime-managed` with a message naming `scratchpad/`;
- `checkpoints/`, `artifacts/`, `_specs/` — runtime-internal areas; any agent tool access SHALL be blocked by rule `zone.runtime-internal`, and they SHALL be omitted from a root listing and from the results of a `grep` or `glob` performed while a session is bound.

Any other path in the session folder SHALL be governed by the active state's `tools.allow`. A root listing while a session is bound SHALL show the declared mounts (file mounts surfaced even when the session folder holds no such entry) and the agent-addressable areas, and no `workflows` entry, since that prefix is never mounted; a listing outside a bound session SHALL be returned unshaped.

#### Scenario: Scratchpad open in every state

- **WHEN** the agent writes `scratchpad/draft.md` in a state that is granted `write_file` (by the default tools, `tools.allow_always` or its own `tools.allow`) and whose entries name no paths
- **THEN** the write is permitted by rule `tool.scratchpad`

#### Scenario: Offload pointer followed

- **WHEN** the transcript names `large_tool_results/<id>.txt` and the agent calls `read_file` on it with an offset and limit
- **THEN** the read is permitted by rule `tool.offload-read` and returns the requested slice

#### Scenario: Offload write blocked

- **WHEN** the agent calls `edit_file` on a path under `conversation_history/`
- **THEN** the call is blocked with rule `zone.runtime-managed` and a message directing writes to `scratchpad/`

#### Scenario: Internal area unreachable

- **WHEN** the agent lists `/` or attempts to read `_specs/<hash>.json`
- **THEN** `checkpoints`, `artifacts` and `_specs` are absent from the listing and the read is blocked with rule `zone.runtime-internal`

#### Scenario: Scratchpad closed to a file tool the state lacks

- **WHEN** the workflow declares `tools.allow_always: [read_file, ls]` and the agent calls `write_file` on `scratchpad/draft.md` in a state that does not name `write_file`
- **THEN** the call is blocked with rule `tool.not-allowed`, while `read_file` on `scratchpad/draft.md` is permitted by rule `tool.scratchpad`

### Requirement: Offloaded context lands in the session

The fixed root paths Deep Agents' middleware writes evicted content to — `large_tool_results/` for oversized tool results and `conversation_history/` for evicted messages and summarization — SHALL resolve into the executing session's folder (`<sessionId>/large_tool_results/…`, `<sessionId>/conversation_history/…`) through the session store, with no change to the upstream middleware. No offload SHALL touch an authored backend. The system prompt's workspace-zones section, rendered from the resolved mounts, SHALL describe these areas as runtime-managed and read-only beside `scratchpad/`.

#### Scenario: Offload with an object-storage session store

- **WHEN** the consumer configures a backend session store and a tool result exceeds the eviction threshold
- **THEN** the full result is written through that store under the session's folder, with no local filesystem write and no authored-backend write

#### Scenario: Prompt describes the areas

- **WHEN** the system prompt is assembled
- **THEN** its workspace-zones section names `scratchpad/` as writable and the offload areas as read-only, runtime-managed

### Requirement: Session-qualified addressing for runtime-internal callers

Runtime callers that operate outside or across the per-turn binding — the checkpointer, artifact writing, session listing and seeding — SHALL address the session store with an explicit `<sessionId>/…` path as built by `sessionPaths(sessionId)`, and such access SHALL resolve to the same physical location as the agent's id-free access during that session's bound turn. Data shared across sessions SHALL use the session-agnostic `_specs/` prefix, which SHALL resolve at the store root whether or not a session is bound.

#### Scenario: Internal write without a bound session

- **WHEN** the checkpointer writes `<sessionId>/checkpoints/cp-1.json` outside any bound turn
- **THEN** the write lands at that physical path without requiring the session to be bound

#### Scenario: Internal and agent access agree

- **WHEN** `sessions.seed(id, { "scratchpad/notes.txt": "hi" })` writes through the store and the agent later reads `scratchpad/notes.txt` in a turn of session `id`
- **THEN** both resolve to the same file

#### Scenario: Spec snapshot is session-agnostic

- **WHEN** `_specs/<hash>.json` is written during a bound turn
- **THEN** it lands at the store root, not inside the session's folder

### Requirement: One retention model

Every area of a session's folder — `scratchpad/`, the offload areas, checkpoints and artifacts — SHALL be durable and kept for inspection after a turn ends. Nothing SHALL be discarded on completion; a session's state SHALL be removed only through `sessions.delete(sessionId)`.

#### Scenario: Scratchpad persists after the turn

- **WHEN** a session's turn completes
- **THEN** its `scratchpad/` contents remain readable, with the same lifecycle as its checkpoints and offloaded context

### Requirement: Session stores

The SDK SHALL own the logical session namespace — the `<sessionId>/…` layout, the reserved areas, the `_specs/` prefix, session-scoped routing and lazy creation — while the consumer SHALL own physical storage through a `SessionStore` (`kind`, `backend`, `capabilities: { list, delete }`, `deleteSession`). Three factories SHALL be exported: `createFilesystemSessionStore({ dir })` (listable and deletable; deletion contained under `dir`), `createBackendSessionStore({ backend, prefix?, deleteSession?, list? })` (any `BackendProtocolV2`; the `prefix` is applied inside the store and never appears in an SDK- or agent-visible path; `delete` capability only when `deleteSession` is supplied), and `createMemorySessionStore()` (Deep Agents `StoreBackend` over an `InMemoryStore`; nothing touches disk). With the default filesystem backend and no `sessionStore`, assembly SHALL default to a filesystem store at `<rootDir>/sessions/` (`DEFAULT_SESSIONS_DIR`), which the repository keeps gitignored. With a custom `backend` and no `sessionStore`, assembly SHALL throw `SessionStoreRequiredError` naming the three factories.

#### Scenario: Zero-config default

- **WHEN** `createAgent()` is called with no `backend` and no `sessionStore`
- **THEN** session `chat-42` lives under `<rootDir>/sessions/chat-42/`

#### Scenario: Backend store with prefix

- **WHEN** `createBackendSessionStore({ backend, prefix: "tenants/a" })` is used and a session writes a checkpoint
- **THEN** the record is stored through `backend` under `tenants/a/<sessionId>/checkpoints/…`, and no result path returned to the SDK or the agent carries `tenants/a`

#### Scenario: Custom backend requires a store

- **WHEN** `createAgent({ backend })` is called without `workspace.sessionStore`
- **THEN** assembly throws `SessionStoreRequiredError`

#### Scenario: Non-deletable store

- **WHEN** `sessions.delete(id)` is called over a backend store constructed without `deleteSession`
- **THEN** it throws `SessionStoreCapabilityError` and nothing is deleted

### Requirement: Session ids are validated at every ingress

A session id SHALL be rejected — via `sessionIdRejection` and `SessionStoreIdError`, both pure (`core/session-id.ts`) and exported from the root and from `@archmax-ai/harness/spec` so a host refuses a bad id with the same words before it reaches a store — when it is empty after stripping leading slashes, contains a `..` segment, has a first segment equal to a reserved root name (a session area or, when the resolved mounts are supplied, a declared mount), or holds `~` in any shape but a child's (`<root>~<n>` at any depth, `<root>` free of `~`). `~` separates a child's dispatch number from its parent's id, so anything that begins with a session's id followed by `~` is one of its child sessions, and a host's own id is never read as one. The check SHALL run where an id becomes a store address: binding a turn (governed or plain), `sessions.seed`, `sessions.delete`, and the memory and filesystem stores' own deletion. A child session's id SHALL be `<parent>~<n>` (see `delegation`), derived rather than minted, and `parentSessionId` SHALL be derivable from it.

#### Scenario: Reserved id refused before any write

- **WHEN** a turn is bound to session id `skills` or `_specs`
- **THEN** it is refused with a message naming the reserved root name, before any session state is written

#### Scenario: Traversing id refused

- **WHEN** `sessions.delete("../x")` is called
- **THEN** it throws `SessionStoreIdError` and nothing outside the store is touched

#### Scenario: A host's id holding the child separator is refused

- **WHEN** a turn is bound to session id `tenant~conversation`
- **THEN** it is refused with a message saying `~` is reserved for a child session's id, while
  `s1~2`, `s1~2~1` and the 0.5 child shape `s1~start:enrich:0` all bind

### Requirement: Durable checkpointer

Absent a caller-supplied `checkpointer`, assembly SHALL use `BackendCheckpointSaver`: a LangGraph `MemorySaver` with **write-through** to the session store and **lazy per-session replay**. Every checkpoint (`{ k: "cp", ns, id, parent, cp, md }`) and pending write (`{ k: "w", ns, id, ik, taskId, channel, val }`) the parent accepts SHALL be persisted as one immutable JSON file under `<sessionId>/checkpoints/` (`cp-<key>.json`, `w-<key>.json`, key base64url-encoded and digest-truncated to fit a 255-byte file name); an "already exists" collision, which a create-only backend reports, SHALL be ignored. The first access to a session (`getTuple`, `list`, `put`, `putWrites`) SHALL replay its files into memory, a failed replay retrying on the next access; a listing that names no `thread_id` SHALL hydrate every non-reserved folder at the store root. `deleteThread` SHALL evict the session from memory and mark it as not to be replayed; physical removal is the store's job. **Evicting** a session SHALL drop its checkpoints and pending writes from memory without that mark, so its next access replays it from the store as the first access after a restart does. A session whose namespace holds no checkpoint yet (a write still in flight) SHALL read as having no checkpoint, never fail the read. The saver SHALL assume one writer per session id. A caller-supplied checkpointer SHALL be used as-is and the store not consulted for checkpoints.

#### Scenario: Session survives a process restart

- **WHEN** a session runs, the process exits, and a new process assembles the agent over the same store
- **THEN** invoking the same `thread_id` continues from the checkpointed position, variables, trail and transcript

#### Scenario: Checkpoints follow the store

- **WHEN** the session store is a backend store over object storage
- **THEN** checkpoint records are read and written through it with no change to the saver

#### Scenario: Deleted session is not resurrected

- **WHEN** `sessions.delete(id)` evicts a session and a later access names the same id
- **THEN** no record files are replayed for it

#### Scenario: An evicted session replays from the store

- **WHEN** a session is evicted and a later access names the same id
- **THEN** its record files are replayed and the access reads the same latest checkpoint it read before the eviction

#### Scenario: A half-written session reads as absent

- **WHEN** a checkpoint write for a session has created its namespace but not yet stored the checkpoint, and `getTuple` reads that session
- **THEN** the read returns no checkpoint rather than throwing

### Requirement: Disposing a session frees its checkpoints from memory

`agent.dispose(sessionId)`, on a governed or a plain agent, SHALL evict from the default checkpointer the session and every child session under it (`<sessionId>~<n>`, at any depth). Afterwards the checkpointer SHALL hold nothing in memory for those ids, and their records in the session store SHALL be untouched. A later `send`, `sessions.get` or other read of a disposed session SHALL replay it from the store and continue from its checkpointed position, variables, trail and transcript. A session whose id merely starts with `sessionId` (`<sessionId>-2`) SHALL NOT be evicted. With a caller-supplied `checkpointer`, `dispose` SHALL leave the checkpointer untouched. `dispose` SHALL stay synchronous and idempotent, and SHALL be safe to call on an id the checkpointer has never seen. `sessions.delete(sessionId)` SHALL still leave the session marked as not to be replayed.

#### Scenario: Disposing finished sessions does not grow memory

- **WHEN** a host runs one turn on each of many new session ids with the default checkpointer, disposing each once its turn settles
- **THEN** the checkpointer holds in memory no checkpoint or pending write for any disposed session

#### Scenario: A disposed session continues on its next turn

- **WHEN** a session runs a turn, is disposed, and is then sent another turn under the same id
- **THEN** the turn continues from the retained state with the earlier transcript, variables and trail, as after a restart

#### Scenario: Child sessions are evicted with their parent

- **WHEN** a session dispatched a sub-workflow, so the checkpointer holds `<id>` and `<id>~1`, and the host disposes `<id>`
- **THEN** neither `<id>` nor `<id>~1` is held in memory, and a session `<id>-2` is still held

#### Scenario: A host-supplied checkpointer is left alone

- **WHEN** an agent is assembled with its own `MemorySaver` and the host disposes a session
- **THEN** that saver still holds the session, and a later turn continues it from memory

#### Scenario: A deleted session stays deleted

- **WHEN** `sessions.delete(id)` removes a session and a later access names the same id
- **THEN** no record files are replayed for it, whatever order eviction and deletion run in

### Requirement: A session is extended, never copied

The runtime SHALL model a conversation as exactly one session: one checkpoint chain under one `thread_id`, one folder, one position in the machine. Each turn SHALL run on the same session id, continuing the retained position, variables, trail and transcript; the runtime SHALL never mint a second identity for an existing session, and a caller SHALL NOT need to replay earlier messages. An id SHALL be minted (`session-<uuid>`) only for a firing that declares no session. The checkpointed `status` SHALL be one of `running`, `completed`, `failed`, `rejected`, `awaiting_decision`, `awaiting_input`; `completed`, `failed` and `rejected` SHALL classify as **finished** and the rest as **open** (`classifyStatus`, `isFinished`), and a parked session SHALL never be reported finished. The checkpointed state SHALL also carry the `specHash` the session last ran under, its `entryState`, its current `trigger`, and, for a session whose last turn ended with `archmax_raise`, its exit record.

#### Scenario: Second turn on the same session

- **WHEN** a session's previous turn finished in `orders-question` and a new message arrives for it
- **THEN** the turn runs on the same session id and begins in `orders-question`, not at the trigger's entry state

#### Scenario: Parked session is open

- **WHEN** a session parks on `archmax_wait`, including in a terminal state
- **THEN** its status is `awaiting_input`, its classification is `open`, and no surface reports it completed

#### Scenario: Failed session is finished

- **WHEN** a session's turn ends with `archmax_raise`
- **THEN** its status is `failed`, its classification is `finished`, and the next firing for it is
  resolved as a `turn`

### Requirement: Session resolution and disposition

`agent.workflow.resolveSession({ trigger?, variables?, sessionId?, sessionPath? })` SHALL derive the session id from the most specific source — an explicit `sessionId`; else a dotted **session path** over the firing's variables (the caller's `sessionPath`, then the assembly's, then the invoking trigger's `session:` declaration on the state it enters, all read by one parser); else a minted id — and classify the disposition from the session's own checkpoint without invoking the graph or a model: `turn` (no prior state or finished; `startState` is the retained position when the current spec still declares it, else the trigger's entry state), `resume` (`awaiting_input`; any trigger resumes the parked state), or `reply` (`awaiting_decision`; the message is answered without routing). A session mid-turn (`running`) SHALL fail closed with `SessionNotResumableError`. A declared path that does not resolve SHALL fall back to a minted id with a `warning` event naming the trigger and path; a malformed caller path SHALL throw `InvalidSessionPathError`; a first turn under a trigger no state declares SHALL throw `UnknownSessionTriggerError`. `agent.workflow.send(sessionId, input)` SHALL apply the disposition, returning an `Outcome` whose `disposition` is `turn`, `decide`, `reply` or `deliver`.

#### Scenario: Declared path resolves the id

- **WHEN** state `intake` declares `triggers: { email_received: { session: triggers.-1.conversationId } }` and a firing supplies `triggers: [{ conversationId: "A" }, { conversationId: "B" }]`
- **THEN** the session id is `B`

#### Scenario: Parked session takes the firing

- **WHEN** the session is parked `awaiting_input` in `clarify` and a firing arrives whose trigger enters a state
- **THEN** the disposition is `resume` naming `clarify`; no competing turn starts

#### Scenario: Mid-turn session fails closed

- **WHEN** a firing arrives for a session whose status is `running`
- **THEN** resolution throws `SessionNotResumableError` naming the session and status

#### Scenario: An event with no start trigger names its session

- **WHEN** a host delivers an event that must not start a run (a closed ticket, say) for which no state declares a trigger
- **THEN** it names the session — `agent.workflow.send(sessionId, { delivery })` or `archmax deliver <session> --trigger <id>` — or supplies a `sessionPath` on the firing; a firing that names neither and whose trigger no state declares throws `UnknownSessionTriggerError`

### Requirement: Content-addressed spec snapshots

`computeSpecHash(spec)` SHALL hash the spec with object keys sorted at every level and every runtime-inert `metadata` block removed — at the root and on each state, a grader or code state included — so key order, formatting and canvas state never change the hash. A governing edit SHALL change it, a grader state's `instructions` or `model` and a code state's `script` included. At each turn boundary whose machine `specHash` differs from the one the session last recorded, the runtime SHALL write that governing spec (without any `metadata` block) to `_specs/<specHash>.json` at the store root unless the file exists; a losing create race SHALL be treated as success and any other write failure SHALL be a `warning` event, never a turn failure. `agent.getSpecSnapshot(hash)` SHALL return the persisted `MachineSpec` or `null`.

The persisted snapshot SHALL carry each grader state's `instructions` and `model` and each code state's `script`: a grader or a code state governed the session being recorded, so the record of what governed it is incomplete without the standard each grader decided against and the script each code state ran.

#### Scenario: Hash ignores host metadata at every position

- **WHEN** two specs differ only in a `metadata` block at the root or on a state, a grader state included
- **THEN** `computeSpecHash` is identical and the persisted snapshot omits every such block

#### Scenario: A grader's criteria edit is a governing edit

- **WHEN** two specs differ only in the `instructions` of one grader state, the standard its
  grader decides against
- **THEN** `computeSpecHash` differs and a snapshot is written for the new hash

#### Scenario: Definition changes between turns

- **WHEN** a session's first turn runs under spec A, `workflow.yaml` is edited to B, and the session takes a second turn
- **THEN** snapshots exist for both hashes and the session's recorded `specHash` is B's

#### Scenario: Unknown hash

- **WHEN** `getSpecSnapshot` is called with a hash no session has recorded
- **THEN** it resolves to `null` rather than throwing

### Requirement: Session operations

The agent SHALL expose `sessions.list()`, `sessions.get(sessionId)`, `sessions.messageCount(sessionId)`, `sessions.delete(sessionId)` and `sessions.seed(sessionId, files)` over the configured store. `messageCount()` SHALL read the transcript length off the latest checkpoint through `getTuple` alone (`0` for a session that has not run), so a host reads it before a turn and slices what the turn appended with `messagesSince` afterwards. `list()` SHALL enumerate the store root's non-reserved folders and project each latest checkpoint, returning `[]` when the checkpointer is not the `BackendCheckpointSaver` or the store cannot list. `get()` SHALL project one session through `getTuple` alone, so it works for any checkpointer, and return `null` for a session that has not run. `delete()` SHALL evict the session from the live checkpointer, remove its namespace through the store, release its per-session resources, and return whether anything was removed. `seed()` SHALL classify every key against the resolved mounts and write only paths in the governed session zone or `scratchpad/` at `<sessionId>/<path>` — strings verbatim, other values as JSON — rejecting the whole call when any key classifies as authored, internal, offload, root or escaping.

A `SessionSummary` SHALL carry `sessionId`, `status`, `classification`, `workflowState`, `specHash`, and for a parked session `state` (the state awaiting a decision or input) plus, for an `archmax_wait` park, `waitReason` and any absolute `resumeAt`; for a `failed` session, `exit` (`{ success: false, code, reason }`); `variables` as the checkpoint holds them (`name -> { value, locked }`, omitted when empty — the reserved `title` variable, when set, names the session's task for a listing); `usage` when anything was spent; and `parentSessionId` for a child session. Malformed checkpointed variables, usage or exit records SHALL read as absent rather than failing the listing.

#### Scenario: Listing parked sessions

- **WHEN** one session is parked at a human state and another completed its latest turn
- **THEN** the listing reports the first with status `awaiting_decision` and its `state`, and the second `completed`

#### Scenario: Scheduled park listed

- **WHEN** a session parked with `until: "1d"` is listed
- **THEN** its summary carries the absolute `resumeAt`, and a park without a due time carries none

#### Scenario: Failed session listed

- **WHEN** a session whose latest turn ended with `archmax_raise({ code: "orders-unavailable", … })` is listed
- **THEN** its summary carries status `failed`, classification `finished` and `exit` with that code
  and reason

#### Scenario: Delete through the store

- **WHEN** `sessions.delete(id)` runs on a filesystem store
- **THEN** that session's checkpoints, artifacts, scratchpad and offloaded context are removed, and other sessions and `_specs/` are untouched

#### Scenario: Seeding a protected area rejected

- **WHEN** `sessions.seed(id, { "checkpoints/x.json": "..." })` is called
- **THEN** it throws naming the path and its zone, and nothing from that call is written

### Requirement: Session artifacts

`agent.emitRunArtifacts(sessionId, trajectory, { trail? })` SHALL write, through the workspace, under `<sessionId>/artifacts/` (paths from `runArtifactPaths`): `graph.json` and `graph.mmd` — for a governed session the machine's own topology from the spec (states, declared transitions, `on_error` routes as conditional edges, one start edge per trigger, human states marked), for a plain agent the compiled graph; `trajectory.json` — the supplied ordered record stamped with the session id; `metadata.json` — `sessionId`, `workflow`, `runtimeContract`, `packageVersion`, `specHash` (governed only) and `usage` when any was spent; `trail.json` — `{ sessionId, workflow, steps }` from the supplied trail or a fresh checkpoint read; `variables.json` — every checkpointed variable as `{ value, locked }`, an empty store written as an empty map. When the checkpoint cannot be read and no trail was supplied, `trail.json` and `variables.json` SHALL be skipped rather than written empty; a plain agent writes neither. Emission SHALL be best-effort: a write failure SHALL be a `warning` event with scope `run-artifacts` and a `null` return, never a thrown error.

#### Scenario: Governed graph comes from the spec

- **WHEN** artifacts are emitted for a governed session
- **THEN** `graph.json` lists the spec's states, transitions and `on_error` edges, and `metadata.json` carries the `specHash` that `getSpecSnapshot` resolves

#### Scenario: Trail reflects a resume

- **WHEN** a parked session is resumed by a decision and artifacts are emitted again
- **THEN** `trail.json` holds the `human` step alongside every step recorded before the park

#### Scenario: Unreadable checkpoint skips trail and variables

- **WHEN** the session's checkpoint cannot be read and no trail was supplied
- **THEN** graph, trajectory and metadata are written and `trail.json` and `variables.json` are not

#### Scenario: Write failure warns

- **WHEN** the store rejects an artifact write
- **THEN** a `warning` event is emitted and the call resolves to `null`

### Requirement: Audit trail

The runtime SHALL record an ordered `auditTrail` in checkpointed state, one `TrailStep` (`to`, `kind`, `ts`, optional `reason`, and for `sub-workflow` steps `workflow` and `status: ok | error`) at every commit site: `trigger` at each turn boundary (`to` the opening state, `reason` the trigger id); `agent` on a committed `archmax_advance` of the session's agent with its reason; `grader` and `code` on a committed move out of a grader or a code state, with its reason (see `automated-states`); `human` on a decision at a human state (`to` the chosen target, or the parked state itself when the decision ends the session), with the comment as reason when given; `reset` on `archmax_reset`; `on_error` when a failure, an automated state's included, routes to the state's `on_error` target; `sub-workflow` once per child session, with `to` the calling state. The step kinds SHALL be exactly `trigger`, `agent`, `human`, `grader`, `code`, `sub-workflow`, `reset` and `on_error`. A refused or invalid transition SHALL append nothing, and neither SHALL an automated state's advance that its run discards. The channel's fold SHALL treat an equal list as a no-op echo, an extension as a replacement, and anything else as an append, so every step a state commits is retained in commit order and the order is total. A child session's trail SHALL never be spliced into the parent's. The trail SHALL be exposed on every `Outcome`, on `SessionView.auditTrail`, in `trail.json`, and to a grader and a code state's script alike through `archmax_get_history`; a checkpoint predating the field SHALL read as an empty trail.

#### Scenario: Turn opening recorded

- **WHEN** a turn opens in state `identify-case` under trigger `manual`
- **THEN** the trail gains `{ to: "identify-case", kind: "trigger", reason: "manual" }`

#### Scenario: Refused transition leaves no step

- **WHEN** the agent's `archmax_advance` is refused because it names a state its state declares no transition to, or a target whose `requires` the variables do not meet
- **THEN** no step is appended

#### Scenario: Automated moves are recorded under their type

- **WHEN** code state `check-refund` advances to `refund-review` with reason `matches the policy`, and in an enrichment session grader state `review-enrichment` advances to `enrichment-reported` with reason `every order has one matching enrichment`
- **THEN** the first session's trail gains `{ to: "refund-review", kind: "code", reason: "matches the policy" }`, and the second's `{ to: "enrichment-reported", kind: "grader", reason: "every order has one matching enrichment" }`

#### Scenario: A discarded advance leaves no code step

- **WHEN** a code state's script calls `tools.archmax_advance` and then throws, and the state declares an `on_error` target
- **THEN** no `code` step is appended, and an `on_error` step to that target is

#### Scenario: Delegation recorded in the calling state

- **WHEN** state `enrich` calls `archmax_workflow_enrich-order` three times in one batch
- **THEN** three `sub-workflow` steps with `to: "enrich"` are recorded in call order, none of the child's own steps appear, and a later `archmax_advance` adds an `agent` step after them

### Requirement: Token accounting

After every model call the governance middleware SHALL read the provider's usage from the AI message (`usage_metadata` with `input_token_details.{cache_read,cache_creation}`, or the OpenAI-compatible, Responses API and Anthropic raw shapes, a cache count taken from the first of them that reports it as more than zero, so a gateway's own cache-write key in the raw usage — `prompt_tokens_details.cache_write_tokens` or `cache_creation_tokens`, `cache_creation_input_tokens` — is read where `usage_metadata` lacks it), treating a missing field as zero, and emit one `model-usage` event carrying `state`, `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheCreationTokens`, the `model` it was priced against, and `costUsd` when priced; the default model client SHALL request usage in its stream (`streamUsage: true`). A grader's model calls (see `automated-states`) SHALL be read, normalized and priced by the same rules, each emitting one `model-usage` event whose `state` is the grader state, and SHALL count toward the session's cumulative usage. The reported `inputTokens` SHALL be the **total** input count, of which `cacheReadTokens` and `cacheCreationTokens` are a breakdown: a provider shape that reports those counts beside an input count that excludes them SHALL be normalized to the inclusive total, so one reading holds whatever the provider sent. Cost SHALL come from a `PricingTable` (USD per million tokens; `input`, `output`, `cacheRead`, `cacheWrite`, a missing cache rate falling back to the input rate) resolved by exact model id, then the longest key that is a substring of the id, then `default`; the id resolved against SHALL be **the one the response reported, else the one the runtime asked the endpoint to run, else none** — a response that names no model SHALL NOT cost the call its price, and the id actually used SHALL appear on the event. Cost SHALL charge the input rate on the input tokens that were neither served from nor written to cache, and the cache rates on the remainder, never charging a cached token twice; a breakdown exceeding the reported total SHALL clamp the full-rate portion at zero rather than going negative. The `pricing` assembly option SHALL take precedence over `ARCHMAX_PRICE_INPUT`, `ARCHMAX_PRICE_OUTPUT`, `ARCHMAX_PRICE_CACHE_READ` and `ARCHMAX_PRICE_CACHE_WRITE` (which populate the `default` key); an unpriced model SHALL report tokens only and never a cost of zero. A call whose answer reports no tokens at all SHALL carry no `costUsd` however it is priced: every call sends a prompt, so it reported nothing, and a cost of zero would book it as measured and free. The session's cumulative `UsageSummary` SHALL be written to the checkpointed `usage` channel after each call (a grader's calls when its run commits), so totals survive parks and process restarts, and SHALL be read from the checkpoint onto `Outcome.usage`, `SessionSummary.usage` and `metadata.json` (the in-memory tracker is the fallback when the checkpoint holds none). The exported `createUsageTracker({ onEvent? })` SHALL accumulate `model-usage` events per session from the event envelope's `sessionId`, forward every event to the wrapped subscriber, and expose `totals(sessionId?)`, `bySession()` and `reset()`.

#### Scenario: Cache detail captured while streaming

- **WHEN** a streamed response reports cached-input detail beside its input and output counts
- **THEN** the `model-usage` event records cache-read and cache-creation tokens in their own fields, and `inputTokens` is the total that includes them

#### Scenario: A provider that echoes no model id is still priced

- **WHEN** a response carries usage but names no model, and a price table holds an entry keyed by the id the runtime asked the endpoint to run
- **THEN** that entry prices the call, `costUsd` appears on the `model-usage` event, and the event's `model` is the configured id

#### Scenario: The served model outranks the requested one

- **WHEN** a response names a model different from the one the runtime asked for, and the price table holds an entry for each
- **THEN** the call is priced from the entry for the model that answered, and the event's `model` is the reported id

#### Scenario: Cached tokens are charged once

- **WHEN** a call reports 20,000 input tokens of which 18,000 were served from cache, priced at an input rate and a lower cache-read rate
- **THEN** `costUsd` charges 2,000 tokens at the input rate and 18,000 at the cache-read rate, not 20,000 at the input rate plus 18,000 at the cache-read rate

#### Scenario: A disjoint provider shape is normalized

- **WHEN** a raw provider shape reports an input count that excludes its cache-read count
- **THEN** `inputTokens` reports the two combined and the call is priced identically to the same usage reported inclusively

#### Scenario: A gateway's cache write is read from the raw usage

- **WHEN** a streamed answer's `usage_metadata` carries no cache write and the raw usage it carries reports one under `prompt_tokens_details.cache_creation_tokens`
- **THEN** the `model-usage` event's `cacheCreationTokens` is that count and the call is priced with those tokens at the cache-write rate

#### Scenario: An answer reporting no tokens is not priced

- **WHEN** a priced model's endpoint streams its answers without usage, so each answer's `usage_metadata` counts zero tokens
- **THEN** each call's `model-usage` event carries zero counts and no `costUsd`, and the session's usage carries no `costUsd`

#### Scenario: Unpriced model omits cost

- **WHEN** no `pricing` option and no `ARCHMAX_PRICE_*` variable is set
- **THEN** every `model-usage` event, `Outcome.usage` and `SessionSummary.usage` carry token counts and no `costUsd`

#### Scenario: A grader's calls count toward the session

- **WHEN** in one turn the session's agent makes one model call and a grader state's grader makes two, each reporting usage
- **THEN** three `model-usage` events are emitted, two of them naming the grader state, and `sessions.get(id).usage` holds the sum of all three

#### Scenario: Totals survive park and resume

- **WHEN** a session consumes tokens, parks at a human state, the process exits, and the session resumes elsewhere and consumes more
- **THEN** `sessions.get(id).usage` and the emitted `metadata.json` carry the sum of both stretches

#### Scenario: Tracker separates concurrent sessions

- **WHEN** two sessions run concurrently on one assembled agent with the tracker's handler as `onEvent`
- **THEN** `totals("a")` and `totals("b")` each hold only their own session's usage and `totals()` holds the sum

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

### Requirement: Reads are text only

The workspace router SHALL serve `read` as text only. After routing a read (file mount or composite,
as today), it SHALL refuse the result as **binary** when any of these holds:

- the MIME type the route reports, or else the one Deep Agents' `read_file` derives from the path's
  extension, is not a text type. The text types SHALL be Deep Agents' own (`text/*`,
  `application/json`, `application/javascript`, `image/svg+xml`) plus `application/xml` and every
  structured-syntax `+xml` or `+json` type, each compared without its parameters and case, so the
  refused types are images other than SVG, audio, video, PDF, PPT/PPTX and every other non-text
  type;
- the content is bytes rather than a string;
- the content is a string containing a NUL character (a binary file whose extension maps to text).

A binary read SHALL be answered with the backend protocol's `{ error }`, which `read_file` renders
as `Error: …`, and SHALL NOT carry the file's content in any form. The error SHALL name the path in
workspace form, the MIME type (`application/octet-stream` when only the content showed the file is
binary), and the size when the route returned the bytes, and SHALL say the file was not read and
that `read_file` returns text files only — for example:
`'scratchpad/chart.png' is a binary file (image/png, 24.1 KB) and was not read; read_file returns text files only.`
A route's own `{ error }` (a missing file, a directory, a refused symlink) SHALL be returned
unchanged, and a text result SHALL be returned with its content unchanged. A text result under a type
Deep Agents' `read_file` would hand on as a base64 block (`application/xml`, a `+xml` type, JSON
with a parameter) SHALL be relabelled `text/plain`, so `read_file` returns it as text.

The refusal is the workspace's answer, not a governance verdict: no kernel rule fires and no
`tool-blocked` event is emitted; the call settles as an ordinary tool result. It SHALL hold for every
caller of `read` — the model's `read_file`, a sandbox script's `tools.readFile` (an agent's
`archmax_eval`/`archmax_run` script or a code state's script), which receives the error text as its
string result — and for every route, the session zone, every mount and a consumer's custom backend
alike, with one exception: with the `images` assembly option on, the model's own `read_file` of an
image is answered as "An image the agent reads reaches the model" says. `readRaw` SHALL be
unaffected.

The `read_file` description handed to the model, in a governed and a plain agent alike, SHALL NOT
promise multimodal content: Deep Agents' lines saying images, audio, video and PDFs return
multimodal content blocks SHALL be replaced by one line saying a binary file is not returned and is
reported as binary — and, with `images` on, that a PNG, JPEG, GIF or WebP image is shown right after
the tool result. When those lines are not found, the description SHALL be left unchanged and one
`warning` event SHALL say the upstream text may have been reworded.

#### Scenario: An image is reported, not returned

- **WHEN** the model calls `read_file` on `scratchpad/chart.png` in an agent without `images`
- **THEN** the tool result is the single text `Error: 'scratchpad/chart.png' is a binary file (image/png, …) and was not read; read_file returns text files only.`, with no image block and no base64 in the message, the `tool-result` event, or the checkpoint

#### Scenario: Every non-text type is refused

- **WHEN** the model reads `.mp3`, `.mp4`, `.pdf` and `.pptx` files from a mount
- **THEN** each read returns the binary notice naming that file's MIME type, and none returns an `audio`, `video` or `file` block

#### Scenario: An unknown-extension binary is refused

- **WHEN** the model reads `scratchpad/export.zip`, whose bytes contain NUL, and a file `scratchpad/blob` with no extension holding the same bytes
- **THEN** both reads return the binary notice with `application/octet-stream`, not UTF-8-decoded content

#### Scenario: Text still reads

- **WHEN** the model reads `skills/order-data/assets/orders.json`, an SVG file, and a Latin-1 text file with an unknown extension
- **THEN** each returns its line-numbered content exactly as before

#### Scenario: A route's own error passes through

- **WHEN** the model reads `scratchpad/missing.png`, which does not exist
- **THEN** the result is the route's not-found error, not the binary notice

#### Scenario: A script gets the notice as text

- **WHEN** an `archmax_eval` script or a code state's script calls `await tools.readFile({ file_path: "scratchpad/chart.png" })`, with or without `images`
- **THEN** the promise resolves to the binary notice string, not JSON carrying base64

#### Scenario: A custom backend's bytes are refused

- **WHEN** a consumer's mount backend answers `read` with `{ content: <Uint8Array>, mimeType: "image/png" }`
- **THEN** the router returns the binary notice naming `image/png` and the byte size

#### Scenario: The runtime's own reads are unaffected

- **WHEN** the runtime reads a file through `readRaw`
- **THEN** it receives the stored data, bytes included, as before

#### Scenario: The description states the contract

- **WHEN** a governed or a plain agent makes a model call that offers `read_file`
- **THEN** the tool's description says binary files are reported as binary and not returned, and does not mention multimodal content blocks

#### Scenario: Reworded upstream text warns once

- **WHEN** Deep Agents' `read_file` description no longer contains the lines the runtime replaces
- **THEN** the description is passed through unchanged and one `warning` event names `read_file`

#### Scenario: XML a store labels by its registered type is text

- **WHEN** the session store reports `scratchpad/docx/word/document.xml` as `application/xml`,
  `word/_rels/document.xml.rels` as `application/vnd.openxmlformats-package.relationships+xml`, and
  `meta.json` as `application/json; charset=utf-8`, and the model calls `read_file` on each and a
  script calls `tools.readFile` on the first
- **THEN** each read returns the file's text, with no binary notice and no `file` block

### Requirement: The workspace carries raw bytes and deletion

The workspace backend SHALL carry `downloadFiles`, `uploadFiles` and `delete` end to end, routing each
path as a read or a write is routed — an exact file mount to its backend, any other path through the
composite — with paths canonicalized first and mapped in and out of every prefix (a mount's route, the
session store's tenancy prefix, the bound session id), so no result names a session id or a
store-internal path. Text-only callers SHALL be unaffected.

The three methods are optional in Deep Agents' protocol, which feature-detects them, and SHALL stay
optional: no wrapper (`mountSubtree`, the session zone, the workspace router) SHALL throw for want of
one, and a store serving only the required methods SHALL serve skills, reads and text copies.
`downloadFiles` SHALL always be present and SHALL read a store without the raw channel through
`readRaw`: bytes as they come, text encoded as UTF-8, and text holding U+FFFD refused with
`permission_denied`, so a download is the file's exact bytes or an error. `uploadFiles` SHALL be
present on the workspace exactly when the session store has it — Deep Agents appends its history
through `uploadFiles` when present and through `edit` otherwise — and a store without it behind
another route SHALL refuse that file with `permission_denied`. `delete` SHALL answer a store without
it with an error.

Deep Agents SHALL be handed the workspace without `delete`, so its own recursive `delete` tool is
neither shown to the model nor able to delete; `remove_file` SHALL be the agent's one way to delete a
file, governed and plain agents alike. The file operations and host tools SHALL keep `delete`.

#### Scenario: Bytes round-trip through the session zone

- **WHEN** a caller uploads a PNG to `scratchpad/a.png` during a bound session and downloads it
- **THEN** the bytes are equal, the result paths read `/scratchpad/a.png`, and a `delete` removes it

#### Scenario: Stores with only the required methods

- **WHEN** every store — the session store and each mount — serves only the protocol's required
  methods, and a plain agent runs with a `skills/` mount
- **THEN** its skills are found, `copy_file` copies a text file byte for byte, and `remove_file`
  answers that the store cannot do that, with no call throwing

#### Scenario: No uploadFiles without the session store's

- **WHEN** the session store has no `uploadFiles`
- **THEN** the workspace has none, and with one, an upload to a writable mount without it is refused
  for that file only

#### Scenario: Deleting is remove_file's alone

- **WHEN** a plain or a governed agent is assembled over a workspace that can delete
- **THEN** the model is shown `remove_file` and no `delete` tool, and a `delete` call named anyway
  answers that deletion is not available

### Requirement: File operations

Every agent, governed or plain, SHALL have three file tools that act on one file without its content
entering the conversation:

- `copy_file({ source, destination, overwrite? })` SHALL write the source's bytes unchanged at the
  destination, text and binary alike, creating the destination's parent folders and leaving the
  source untouched.
- `move_file({ source, destination, overwrite? })` SHALL do the same and then delete the source,
  writing (and verifying) the destination first, so a failure leaves a duplicate rather than a loss.
  A source the workspace serves read-only SHALL be refused before anything is written, governed or not.
- `remove_file({ file_path })` SHALL delete one file.

An existing destination SHALL be refused unless `overwrite: true`, leaving it unchanged. A source and
destination naming the same file after canonicalization SHALL be refused without touching it. A
missing source, a folder, or a path the backend's read refuses (a symlink) SHALL be refused naming the
path, with nothing written; no operation SHALL read or write through a symlink the backend's `read`
or `write` would refuse. A write to a binary-typed path SHALL go through the backend's `write` as
base64, which the backend decodes (Deep Agents' convention), and valid UTF-8 as the text itself;
other bytes SHALL go through `uploadFiles`. Every write SHALL be read back — through
`downloadFiles`, else `readRaw` — and compared with the source's bytes. When the text channel did
not keep them and the backend has `uploadFiles`, the bytes SHALL be uploaded and read back again.
When the destination still does not hold the source's bytes, or the store serving the source can
hand over a non-UTF-8 file only as decoded text, the operation SHALL fail saying so rather than
report success, and a destination it created SHALL be removed again. Every result
SHALL be one line naming the paths in workspace form — `Copied '<source>' to '<destination>'
(<size>).`, `Moved …`, `Removed '<path>'.` — or `Error: …`, and SHALL NOT carry a store's own error
text, which can name host paths or the session id. A host tool SHALL NOT take one of these names.

#### Scenario: A template is copied without being read

- **WHEN** the model copies `skills/data/assets/template.md` (900 lines) to `scratchpad/report.md`
- **THEN** `scratchpad/report.md` holds all 900 lines byte for byte, the tool result is the one
  `Copied …` line, and no line of the file appears in the conversation

#### Scenario: Binary files copy byte for byte

- **WHEN** the model copies a PNG and a `.docx` from a read-only skill bundle into `scratchpad/`
- **THEN** each copy's bytes equal the source's, and the sources are unchanged

#### Scenario: An existing destination needs overwrite

- **WHEN** `scratchpad/out.md` exists and the model copies another file to it, first without and then with `overwrite: true`
- **THEN** the first call is refused and the file is unchanged, and the second replaces it

#### Scenario: A move writes before it removes

- **WHEN** the model moves `scratchpad/a.docx` to `drafts/b.docx`
- **THEN** `drafts/b.docx` holds the bytes and `scratchpad/a.docx` no longer exists

#### Scenario: A move out of a read-only mount writes nothing

- **WHEN** an ungoverned agent calls `move_file` from `skills/data/assets/logo.png` to `scratchpad/logo.png`
- **THEN** the result is an error saying the source is served by a read-only mount, and `scratchpad/logo.png` does not exist

#### Scenario: A store that keeps base64 as given

- **WHEN** the destination's backend stores what `write` hands it unchanged, has no
  `downloadFiles` and no `uploadFiles`, and the model copies a PNG to it
- **THEN** the copy is refused, saying the store did not keep the file's bytes, and the destination
  it created is removed; with `uploadFiles`, the same copy succeeds byte for byte

#### Scenario: A store that cannot hold the bytes

- **WHEN** the session store keeps text-typed files as decoded text and the model copies a `.docx`
  into `scratchpad/`
- **THEN** the result is an error saying the store did not keep the file's bytes, not a success

### Requirement: An image the agent reads reaches the model

`createAgent` SHALL accept `images` — `true`, or `{ maxBytes?, keep? }` — off by default, because a
model without vision rejects an image. With it on, in a governed and a plain agent alike, the model's
`read_file` of a PNG, JPEG, GIF or WebP image that the call's governance allows SHALL answer with one
text line, `Image '<path>' (<type>, <size>) is shown below.`, and before every later model call of
the session the image SHALL be read from the workspace and added to that call's **request** as a
`user` message placed right after the batch of tool results that read it, as an `image_url` part
carrying a data URL. No `tool` message SHALL carry an image part. The image's bytes SHALL NOT enter
the message history, a checkpoint, a `tool-result` event or a script's result; the tool message
records the path only.

An image larger than `maxBytes` (default 10 MB) SHALL be answered with a line saying it was not shown,
and nothing attached. Of the images read in the session, the most recent `keep` (default: all) SHALL
stay attached on later calls; an older one SHALL be named in text as no longer attached. An image
read earlier and since deleted or changed into something else SHALL be named in text as no longer
available, and the model call SHALL go ahead. Every other binary file (HEIC/HEIF, audio, video, PDF,
PowerPoint, `.docx`, `.zip`) SHALL stay refused with the binary notice, option on or off.

#### Scenario: The image follows the tool results

- **WHEN** an agent with `images: true` reads `attachments/photo.png`
- **THEN** the next model request carries the image as an `image_url` part of a `user` message right
  after that batch's tool results, no `tool` message carries an image part, and a chat-completions
  endpoint accepts the request

#### Scenario: No bytes are kept

- **WHEN** that turn ends
- **THEN** the checkpointed history, the `tool-result` event and a script's `tools.readFile` of the
  same file carry no base64

#### Scenario: A deleted image is named

- **WHEN** an image read earlier in the session is deleted and the model is called again
- **THEN** the request names the image as no longer available instead of attaching it, and the call succeeds

#### Scenario: Other binaries stay refused

- **WHEN** an agent with `images: true` reads a PDF
- **THEN** the result is the binary notice and nothing is attached

### Requirement: Files handed to a session land in its attachments folder

The runtime SHALL place every file it hands a session in that session's `scratchpad/attachments/`,
under the source's file name: a host's turn file, a copied delegation argument, and a copied
`file` return. The bytes SHALL arrive exactly. A placement the session store can't carry exactly
SHALL fail, naming the path, and write nothing: it is never written as text it is not. This
applies, for example, to a non-text file in a store without raw-byte upload.

#### Scenario: Bytes arrive exactly

- **WHEN** the runtime places a PDF holding non-UTF-8 bytes into a session on the filesystem
  store
- **THEN** downloading `scratchpad/attachments/<name>.pdf` from that session yields the same bytes

#### Scenario: A store that can't carry the bytes refuses the placement

- **WHEN** the session store has no raw-byte upload and the file is not valid UTF-8 text
- **THEN** the placement fails naming the path, and no file is written at it

### Requirement: An attachment takes a name nothing holds

When a placement's name is already taken in `scratchpad/attachments/`, or reserved by a placement
in flight in the same session, the runtime SHALL insert `-1`, `-2`, … before the last extension,
using the lowest free number. A name with no extension, or one whose only dot leads it, takes the
suffix at its end. A placement SHALL never overwrite a file.

#### Scenario: Suffixes count up

- **WHEN** `report.pdf` and `report-1.pdf` are already in `scratchpad/attachments/` and a third
  `report.pdf` is placed
- **THEN** it lands at `scratchpad/attachments/report-2.pdf`

#### Scenario: Names without an extension

- **WHEN** `notes` and `.env` are each placed twice
- **THEN** the second copies land at `notes-1` and `.env-1`

#### Scenario: Only the last extension moves

- **WHEN** `archive.tar.gz` is placed twice
- **THEN** the second copy lands at `archive.tar-1.gz`

#### Scenario: Concurrent placements in one session do not collide

- **WHEN** two placements of `report.pdf` into one session start before either has finished
- **THEN** one lands at `report.pdf` and the other at `report-1.pdf`, and both files are intact

### Requirement: A host can hand a turn files

`TurnInput.files` SHALL map a variable name to `{ name, content }`, where `content` is raw bytes.
Before the turn boundary the runtime SHALL place each file by the attachment rules and seed the
variable, locked, with the placed path, as a `variables` seed would be. A `name` that is not one
plain file name, or a variable also given in `variables`, SHALL be refused before anything is
written.

#### Scenario: A host file satisfies a file input

- **WHEN** a host sends a turn on `requires: [{ name: invoice, type: file }]` with
  `files: { invoice: { name: "invoice.pdf", content } }`
- **THEN** the session holds `scratchpad/attachments/invoice.pdf`, `invoice` is seeded locked with
  that path, and the turn boundary accepts it

#### Scenario: A later turn's file does not overwrite an earlier one

- **WHEN** a second turn of the same session hands another `invoice.pdf`
- **THEN** it lands at `scratchpad/attachments/invoice-1.pdf` and that turn's `invoice` names it

#### Scenario: A name that is not a plain file name is refused

- **WHEN** `files.invoice.name` is `../invoice.pdf`, `a/b.pdf`, `..` or empty
- **THEN** the send is refused naming `invoice` and the name, and nothing is written

#### Scenario: A variable given twice is refused

- **WHEN** a send carries `invoice` in both `files` and `variables`
- **THEN** it is refused naming `invoice`, and nothing is written

### Requirement: A session's files are stored under its id

A session's agent-visible files SHALL be stored in the session store under `<sessionId>/`, beneath
a backend store's `prefix`: the id-free path `scratchpad/x.txt` in a turn of session `s1` SHALL be
the store path `s1/scratchpad/x.txt`. A host MAY address a session's files through its own handle on
the store as `<sessionId>/<path>`, keyed by `ToolContext.sessionId` for a host tool's work. A child
session's files SHALL be under the child's own id, never its caller's.

#### Scenario: A host writes where the agent reads

- **WHEN** a host tool called in child session `s1~1` writes `s1~1/scratchpad/x.txt` through the
  session store
- **THEN** `read_file scratchpad/x.txt` in that child returns the content, and `s1` holds no
  `scratchpad/x.txt`

#### Scenario: A host reads past the workspace protocol

- **WHEN** a host serves a ranged read, a recursive listing or a presigned URL for a session's file
  through its own store handle
- **THEN** it addresses `<sessionId>/<path>` beneath its store's prefix and reaches the file the
  agent wrote at `<path>`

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

### Requirement: A mount may be declared an authoring mount

A consumer MAY declare a mount `authoring: true`, under a key of its choosing, to serve the
workspace an agent is authored in (its `AGENTS.md`, `workflows/` and `skills/`) to the states that
work on it. An authoring mount SHALL be governed whatever its `governed` flag says, and the spec's
`mounts` lists SHALL NOT open it: a state reaches it through its own `authoring` key (see
`governance`). The resolved names SHALL arrive as `MountPrefixes.authoring` and also in
`MountPrefixes.governed`; a table that declares none resolves to an empty `authoring` list, and a
hand-built `MountPrefixes` without the field SHALL be read as declaring none.

The consumer SHALL own the backend and so what a write means: a draft it applies later, or the files
new sessions load. The runtime SHALL keep reading specs, code-state scripts and cases through the
authoring backend alone, and a key whose first segment is an authoring prefix (`/workflows/`) SHALL
still fail assembly with `MountCollisionError`, authoring mount or not. An authoring mount SHALL be
the one writable mount that may be served by the same backend instance as the authoring backend.

`defaultMounts(rootDir)` SHALL declare no authoring mount.

#### Scenario: An authoring mount in the resolved table

- **WHEN** a consumer mounts `"/agent/"` as `{ backend, readOnly: false, authoring: true }`
- **THEN** `agent` appears in `MountPrefixes.authoring`, `MountPrefixes.governed` and
  `MountPrefixes.writable`

#### Scenario: The reserved prefix stays reserved

- **WHEN** a consumer mounts `"/workflows/"` as `{ backend, authoring: true }`
- **THEN** assembly fails with `MountCollisionError`

#### Scenario: A table without one

- **WHEN** a consumer's table declares no mount `authoring: true`
- **THEN** `MountPrefixes.authoring` is empty and a state's `authoring` key opens nothing
