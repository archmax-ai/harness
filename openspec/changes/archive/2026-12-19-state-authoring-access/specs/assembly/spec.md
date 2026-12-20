## MODIFIED Requirements

### Requirement: Assembly fails closed on misconfiguration

Assembly SHALL refuse, before any model call, each of: a host tool in `tools` whose name carries the reserved `archmax_` prefix, or takes the name of a runtime file operation (`copy_file`, `move_file`, `remove_file`) (`ReservedToolNameError`, naming every offender at once, on the governed and the plain path); a host path declaration for a built-in tool, with an unknown access, or with no argument (`ToolPathsError`); a custom `backend` without `workspace.sessionStore` (`SessionStoreRequiredError`, naming the store factories); a writable mount served by the same backend as the authoring backend and not declared `authoring: true` (`AuthoringBackendExposedError`, naming the mount key); a partly composed workspace whose filesystem default would be built over the working directory (`WorkspaceRootRequiredError`, naming the option); a mount key that shadows a session area (`MountCollisionError`); and a workflow declaring an unsupported runtime contract (`UnsupportedRuntimeContractError`). Each error class a caller can catch SHALL be exported from the package root.

#### Scenario: Reserved tool name

- **WHEN** `tools` contains a tool named `archmax_anything`
- **THEN** assembly throws `ReservedToolNameError` before reading the workflow

#### Scenario: Custom backend without a session store

- **WHEN** `backend` is supplied and `workspace.sessionStore` is not
- **THEN** assembly throws `SessionStoreRequiredError`; storage is never inferred

#### Scenario: Authoring backend behind a writable mount

- **WHEN** a `workspace.mounts` entry is declared writable and its backend is the authoring backend
- **THEN** assembly throws `AuthoringBackendExposedError`

#### Scenario: Authoring backend behind a writable authoring mount

- **WHEN** a `workspace.mounts` entry is declared `{ readOnly: false, authoring: true }` and its backend is the authoring backend
- **THEN** assembly succeeds, and the mount is closed in every state whose spec carries no `authoring` key

#### Scenario: A host tool shadowing a file operation

- **WHEN** a host passes a tool named `copy_file` in `tools`
- **THEN** `createAgent` throws `ReservedToolNameError` naming it, before any model call
