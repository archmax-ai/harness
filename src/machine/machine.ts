import { createWorkflowEventEmitter, type WorkflowEventHandler } from "../core/events.js";
import type { Workspace } from "../core/workspace.js";
import { grantableMounts, isAuthoringMount, type MountPrefixes } from "../core/zones.js";
import { computeSpecHash } from "../workflow/snapshot.js";
import {
  argsSatisfy,
  normalizeAllowEntry,
  pathGuardMatches,
  pathMatchers,
  type GuardResolutionFailure,
  type NormalizedAllowEntry,
} from "./allow.js";
import { normalizeMountGrants } from "./mount-grants.js";
import { describeGlob, type VariableStore } from "./variables.js";
import { loadMachineSpec, type WorkflowSpecPaths } from "./load-spec.js";
import { signatureForTrigger, type TriggerSignature } from "./signature.js";
import {
  MANUAL_TRIGGER,
  triggerBindings,
  type SessionPath,
  type TriggerBinding,
} from "./triggers.js";
import { ADVANCE_TOOL, DEFAULT_TOOLS, STATE_TYPE_TOOLS, TASK_TOOL, workflowSlugFromToolName } from "./tool-names.js";
import { FORBID_ANY_TOOL } from "./spec-schema.js";
import {
  BUILT_IN_TOOL_PATH_TABLE,
  pathArgsOf,
  pathArgNamesOf,
  pathValuesOf,
  type ToolPathTable,
  type ToolPaths,
} from "./tool-paths.js";
import { NO_TOOL_CONNECTIONS, connectionOf, type ToolConnectionTable } from "./tool-connections.js";
import {
  modelSelectionOf,
  specDisabled,
  type AllowEntry,
  type ForbidEntry,
  type HarnessSettings,
  type AuthoringAccess,
  type MachineSpec,
  type MachineTransition,
  type ModelDeclaration,
  type ModelSelection,
  type StateType,
} from "./types.js";

export { DEFAULT_TOOLS, STATE_TYPE_TOOLS, TASK_TOOL };

/**
 * A declared list, or nothing. `validate` builds a machine from a spec whose
 * schema may have failed — so a governance key can hold a scalar or an object
 * here — and reading one as empty keeps every resolver total instead of throwing
 * mid-diagnostic.
 */
function list<T>(value: T[] | undefined): T[] {
  return Array.isArray(value) ? value : [];
}

/**
 * The mount names governance resolves against: a table's governed names and,
 * among them, its authoring mounts. Pass the table's prefixes. A bare list is
 * the governed names of a table that declares no authoring mount: it cannot
 * tell an authoring mount from one a `mounts` list opens.
 */
export type GovernedMounts = readonly string[] | Pick<MountPrefixes, "governed" | "authoring">;

/**
 * {@link GovernedMounts} split by the key that opens each name: the mounts a
 * `mounts` list grants, and the authoring mounts only the workflow's
 * `authoring` key does.
 */
function governedNames(mounts: GovernedMounts): {
  grantable: ReadonlySet<string>;
  authoring: readonly string[];
} {
  const prefixes = "governed" in mounts ? mounts : { governed: mounts };
  return { grantable: new Set(grantableMounts(prefixes)), authoring: prefixes.authoring ?? [] };
}

/**
 * Read-only context a guard check consults: the run's variables (for `${{…}}`
 * substitution) and a sink for the first unresolvable reference, which the
 * kernel escalates to a terminal run failure rather than a retryable block.
 */
export interface GuardContext {
  variables?: VariableStore;
  onUnresolved?: (failure: GuardResolutionFailure) => void;
}

/** Default per-eval timeout (ms) for the agent's scripts and code states' scripts. */
const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * The compiled workflow: what the runtime consults for transitions, tool
 * surfaces, enabled skills and trigger wiring. A pure view over the parsed
 * `spec` — no workspace, no file access. Declarations are read off `spec`
 * directly (`machine.spec.states[slug].instructions`); the methods here are the
 * derived answers.
 */
export class WorkflowMachine {
  /**
   * The entry state: the `manual` start state, else the first declared start
   * state, else the first declared state — so a machine always has one.
   */
  readonly entry: string;

  private bindingsCache?: Map<string, TriggerBinding>;
  private readonly signatureCache = new Map<string, TriggerSignature | undefined>();
  /** The mounts some grant of this spec asks `read_write` for; the spec is frozen, so computed once. */
  private writeRequestedMounts: ReadonlySet<string> | undefined;

  private constructor(
    readonly spec: MachineSpec,
    /**
     * The host's `essentialTools`: always disclosed and permitted in every state,
     * whatever the workflow's `tools.allow_always` declares — the host opted
     * them in, not the workflow. A state's own entry still narrows one.
     */
    private readonly extraEssential: ReadonlySet<string> = new Set(),
    /** Every tool's declared path arguments: the built-ins plus the host's. */
    private readonly toolPathTable: ToolPathTable = BUILT_IN_TOOL_PATH_TABLE,
    /** The host tools that take a connection, and the argument each takes it in. */
    private readonly toolConnectionTable: ToolConnectionTable = NO_TOOL_CONNECTIONS,
  ) {
    if (!spec.states || Object.keys(spec.states).length === 0) {
      throw new Error("Invalid machine spec: missing states");
    }
    this.entry =
      this.startStateForTrigger(MANUAL_TRIGGER) ??
      this.startStates()[0]?.state ??
      Object.keys(spec.states)[0]!;
  }

  /**
   * Load the machine from its two files, or `null` when nothing loads to a
   * usable machine. Load problems other than a missing file are emitted as
   * `warning` events.
   */
  static async load(
    workspace: Workspace,
    paths: WorkflowSpecPaths,
    onEvent?: WorkflowEventHandler,
  ): Promise<WorkflowMachine | null> {
    const emit = createWorkflowEventEmitter(onEvent);
    const { spec, issues, lint, usable } = await loadMachineSpec(workspace, paths);
    for (const issue of [...issues, ...lint]) {
      if (issue.kind !== "missing") {
        emit({ type: "warning", scope: "workflow", message: issue.message });
      }
    }
    return usable && spec ? new WorkflowMachine(spec) : null;
  }

  /** Construct a machine from an already-parsed spec. */
  static fromSpec(
    spec: MachineSpec,
    extraEssentialTools?: Iterable<string>,
    toolPaths: ToolPathTable = BUILT_IN_TOOL_PATH_TABLE,
    toolConnections: ToolConnectionTable = NO_TOOL_CONNECTIONS,
  ): WorkflowMachine {
    return new WorkflowMachine(spec, new Set(extraEssentialTools), toolPaths, toolConnections);
  }

  /**
   * This machine with `extra` path declarations added to its table: how a
   * composition declares the `file` arguments of the delegation tools it binds,
   * which only reading each target's signature reveals. The spec, the host's
   * `essentialTools` and every other declaration are unchanged.
   */
  withToolPaths(extra: Readonly<Record<string, ToolPaths>>): WorkflowMachine {
    if (Object.keys(extra).length === 0) return this;
    const table = new Map(this.toolPathTable);
    for (const [tool, paths] of Object.entries(extra)) table.set(tool, Object.freeze({ ...paths }));
    return new WorkflowMachine(this.spec, this.extraEssential, table, this.toolConnectionTable);
  }

  /** The path arguments `tool` declares, or `undefined` for a tool with none. */
  toolPaths(tool: string): ToolPaths | undefined {
    return this.toolPathTable.get(tool);
  }

  /** The arguments a `paths:` guard on `tool` matches. */
  pathArgs(tool: string): string[] {
    return pathArgsOf(this.toolPaths(tool));
  }

  /** The values a `paths:` guard on `tool` tests for a call with `args`. */
  pathValues(tool: string, args: Record<string, unknown>): unknown[] {
    return pathValuesOf(tool, this.toolPaths(tool), args);
  }

  /**
   * The argument through which `tool` takes the connection a call runs through, as the host
   * declared it (`toolConnections`), or `undefined` for a tool that takes none — whose entries'
   * `connection` the runtime does not read.
   */
  connectionArgument(tool: string): string | undefined {
    return this.toolConnectionTable.get(tool);
  }

  /**
   * Whether an entry's `connection` matches the connection a call of `tool` names. A grant naming
   * a connection matches a call through it, and one naming none only a call naming none. A denial
   * naming none matches every call, so a bare denial still denies the tool whatever connection it
   * names. For a tool that takes no connection the entry's `connection` is not read, except that a
   * `*` denial naming one is about connections, and so matches no call of such a tool.
   */
  connectionMatches(
    entry: Pick<NormalizedAllowEntry, "tool" | "connection">,
    tool: string,
    args: Record<string, unknown>,
    side: "grant" | "deny",
  ): boolean {
    const argument = this.connectionArgument(tool);
    if (argument === undefined) return !(side === "deny" && entry.tool === FORBID_ANY_TOOL && entry.connection !== undefined);
    const named = connectionOf(args, argument);
    if (entry.connection === undefined) return side === "deny" || named === undefined;
    return named === entry.connection;
  }

  /**
   * The connections `state` grants `tool` through, each once, in the order its effective entries
   * name them; none for a tool that takes no connection.
   */
  grantedConnections(state: string, tool: string): string[] {
    if (this.connectionArgument(tool) === undefined) return [];
    const named = this.effectiveEntries(state).flatMap((entry) =>
      entry.tool === tool && entry.connection !== undefined ? [entry.connection] : [],
    );
    return [...new Set(named)];
  }

  /**
   * A call's arguments as the tool receives them: where `tool` takes a connection, the call leaves
   * it out, and every effective entry of `state` naming the tool names one and the same
   * connection, that connection set in the declared argument. Otherwise `args` unchanged — a call
   * that names its connection, a state granting the tool through several (the call is then refused
   * naming them), or one whose entries name none.
   */
  withConnection(state: string, tool: string, args: Record<string, unknown>): Record<string, unknown> {
    const argument = this.connectionArgument(tool);
    if (argument === undefined || connectionOf(args, argument) !== undefined) return args;
    const entries = this.effectiveEntries(state).filter((entry) => entry.tool === tool);
    if (entries.length === 0 || entries.some((entry) => entry.connection === undefined)) return args;
    const connections = new Set(entries.map((entry) => entry.connection));
    if (connections.size !== 1) return args;
    return { ...args, [argument]: [...connections][0] };
  }

  /**
   * Whether a denial entry governs `tool` by name alone: it names the tool and guards neither an
   * argument nor, for a tool that takes a connection, a connection. Such a denial removes the
   * tool from the state's surface; any other denies only the calls it matches.
   */
  private deniesByName(entry: NormalizedAllowEntry): boolean {
    const { tool, argMatchers, connection } = entry;
    if (!tool || argMatchers) return false;
    if (connection === undefined) return true;
    return tool !== FORBID_ANY_TOOL && this.connectionArgument(tool) === undefined;
  }

  /**
   * Stable content hash of the spec, written into a session's first checkpoint
   * and compared on resume.
   */
  get specHash(): string {
    return computeSpecHash(this.spec);
  }

  /** Whether this machine is out of service (see {@link specDisabled}). */
  get disabled(): boolean {
    return specDisabled(this.spec);
  }

  /** Runtime knobs from `settings`, defaults applied. */
  get harnessSettings(): HarnessSettings {
    const s = this.spec.settings ?? {};
    return {
      timeoutMs: s.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      memoryLimitBytes: s.memoryLimitBytes,
      maxPtcCalls: s.maxPtcCalls,
      maxResultChars: s.maxResultChars,
    };
  }

  /**
   * The model `state`'s turns run on, or `undefined` when the workflow leaves the
   * choice to the assembly. The one place the chain is derived — the state's
   * `model`, else the root's `settings.model`, each taken whole — so nothing
   * re-implements the precedence. An unknown slug reads as the workflow's own
   * declaration, which is what the runtime wants for a position it cannot resolve.
   */
  modelFor(state: string): ModelSelection | undefined {
    const declared = this.spec.states[state]?.model ?? this.spec.settings?.model;
    return declared === undefined ? undefined : modelSelectionOf(declared);
  }

  /**
   * Every position of this spec that declares a model, in a stable order (the
   * root's first, then each state's in declaration order): what assembly names
   * when nothing can honour a declaration.
   */
  declaredModels(): { at: string; model: ModelSelection }[] {
    const declared: { at: string; model: ModelSelection }[] = [];
    const add = (at: string, model: ModelDeclaration | undefined) => {
      if (model !== undefined) declared.push({ at, model: modelSelectionOf(model) });
    };
    add("settings.model", this.spec.settings?.model);
    for (const [slug, state] of Object.entries(this.spec.states)) add(`states.${slug}.model`, state?.model);
    return declared;
  }

  // --- Skills ---------------------------------------------------------------------

  /**
   * The skills the workflow grants in **every** state: the root's
   * `allow_always`, resolved against the registry. A state's `skills.allow`
   * adds to this list, exactly as `tools.allow` adds to `tools.allow_always`.
   * An absent key grants nothing, the same as `allow_always: []`. A declared
   * slug the registry does not provide is dropped (and reported by `validate`).
   */
  workflowAlwaysSkills(available: readonly string[]): string[] {
    const provided = new Set(available);
    return list(this.spec.skills?.allow_always).filter((slug) => provided.has(slug));
  }

  /** The slugs `skills.forbid_always` denies in every state of this workflow. */
  workflowForbiddenSkills(): string[] {
    return list(this.spec.skills?.forbid_always);
  }

  /**
   * The slugs denied while `state` is active, from either level. Declaration
   * order, workflow-wide first, so a caller rendering them is byte-stable.
   */
  forbiddenSkills(state: string): string[] {
    const workflow = this.workflowForbiddenSkills();
    const own = list(this.spec.states[state]?.skills?.forbid).filter(
      (slug) => !workflow.includes(slug),
    );
    return [...workflow, ...own];
  }

  /**
   * Which level denies `slug` in `state`, or `undefined` if neither does — so a
   * refusal can say whether a list forbade the bundle or nothing granted it.
   */
  skillDenial(state: string, slug: string): "workflow" | "state" | undefined {
    if (this.workflowForbiddenSkills().includes(slug)) return "workflow";
    if (list(this.spec.states[state]?.skills?.forbid).includes(slug)) return "state";
    return undefined;
  }

  /**
   * The skills enabled while `state` is active — the one answer the kernel's
   * skill rule, prompt disclosure, the PTC listing redaction and `validate` all
   * consult.
   *
   * The grant is additive: the state's own `skills.allow` followed by the root's
   * `allow_always`, each in declaration order, deduplicated by slug. The denial
   * beats it: anything `skills.forbid_always` or the state's `skills.forbid`
   * names is removed, so **deny beats allow and no narrower level widens a
   * denial**. Order is declaration order from the frozen spec, so everything
   * rendered from this — the prompt's skills section above all — is byte-stable
   * across the model calls of a turn.
   */
  enabledSkills(state: string, available: readonly string[]): string[] {
    const provided = new Set(available);
    const own = list(this.spec.states[state]?.skills?.allow).filter((slug) => provided.has(slug));
    const always = this.workflowAlwaysSkills(available).filter((slug) => !own.includes(slug));
    const denied = new Set(this.forbiddenSkills(state));
    return [...own, ...always].filter((slug) => !denied.has(slug));
  }

  // --- Authoring ------------------------------------------------------------------

  /**
   * What this workflow may do with the workspace its agent is authored in: the
   * root's `authoring` key, `read` or `read_write`, or `undefined` when it
   * carries none. The key holds in every state, and no `mounts` grant stands in
   * for it; a `mounts` denial still takes an authoring mount away.
   *
   * Tolerant of a malformed value, because `validate` builds a machine from a
   * spec whose schema may have failed: anything but the two accesses is none.
   */
  authoringAccess(): AuthoringAccess | undefined {
    const access: unknown = this.spec.authoring;
    return access === "read" || access === "read_write" ? access : undefined;
  }

  // --- Mounts ---------------------------------------------------------------------

  /**
   * The governed mounts the workflow enables in **every** state: the root's
   * `mounts.allow_always`, filtered to the names the host declared governed. A
   * state's `mounts.allow` adds to this list, exactly as `skills.allow` adds to
   * `skills.allow_always`. An absent key grants nothing, the same as
   * `allow_always: []`. A name the table does not govern is dropped (and
   * reported by `validate`) — an ungoverned mount needs no grant — and so is an
   * authoring mount, which no list opens.
   */
  workflowAlwaysMounts(governed: GovernedMounts): string[] {
    const { grantable } = governedNames(governed);
    return normalizeMountGrants(this.spec.mounts?.allow_always)
      .map((grant) => grant.mount)
      .filter((name) => grantable.has(name));
  }

  /**
   * The names `mounts.forbid_always` denies in every state of this workflow —
   * governed or not, since a denial subtracts an ungoverned mount's standing
   * visibility too.
   */
  workflowForbiddenMounts(): string[] {
    return list(this.spec.mounts?.forbid_always);
  }

  /**
   * The mount names denied while `state` is active, from either level.
   * Declaration order, workflow-wide first, so a caller rendering them is
   * byte-stable.
   */
  forbiddenMounts(state: string): string[] {
    const workflow = this.workflowForbiddenMounts();
    const own = list(this.spec.states[state]?.mounts?.forbid).filter(
      (name) => !workflow.includes(name),
    );
    return [...workflow, ...own];
  }

  /**
   * Which level denies `name` in `state`, or `undefined` if neither does — so a
   * refusal can say whether a list forbade the mount or nothing enabled it.
   */
  mountDenial(state: string, name: string): "workflow" | "state" | undefined {
    if (this.workflowForbiddenMounts().includes(name)) return "workflow";
    if (list(this.spec.states[state]?.mounts?.forbid).includes(name)) return "state";
    return undefined;
  }

  /**
   * The **governed** mounts enabled while `state` is active — the one answer the
   * kernel's mount rule, prompt disclosure, the listing redaction and `validate`
   * all consult. Ungoverned mounts are not in it: they are visible in every
   * state without a grant, and `forbiddenMounts` is what takes one away.
   *
   * The grant is additive: the state's own `mounts.allow` followed by the root's
   * `allow_always`, each in declaration order, deduplicated by name. The denial
   * beats it: anything `mounts.forbid_always` or the state's `mounts.forbid`
   * names is removed, so **deny beats allow and no narrower level widens a
   * denial**. Order is declaration order from the frozen spec, so everything
   * rendered from this is byte-stable across the model calls of a turn.
   *
   * The table's authoring mounts follow, in table order, where the workflow's
   * `authoring` key opens them (see {@link authoringAccess}); a `mounts` grant
   * naming one opens nothing. A denial removes them like any other name.
   */
  enabledMounts(state: string, governed: GovernedMounts): string[] {
    const { grantable, authoring } = governedNames(governed);
    const own = normalizeMountGrants(this.spec.states[state]?.mounts?.allow)
      .map((grant) => grant.mount)
      .filter((name) => grantable.has(name));
    const always = this.workflowAlwaysMounts(governed).filter((name) => !own.includes(name));
    const authored = this.authoringAccess() ? authoring : [];
    const denied = new Set(this.forbiddenMounts(state));
    return [...own, ...always, ...authored].filter((name) => !denied.has(name));
  }

  /**
   * Whether `state` reaches the mount `name` at all: no denial names it, and a
   * governed mount, an authoring one included, is among those the state
   * enables. The one answer the kernel's mount rule and the check on an
   * advance's evidence share.
   */
  mountReachable(state: string, name: string, mounts: MountPrefixes): boolean {
    if (this.mountDenial(state, name)) return false;
    // Closed by default for either kind, whatever a hand-built table lists as governed.
    const closed = isAuthoringMount(name, mounts) || mounts.governed.includes(name);
    return !closed || this.enabledMounts(state, mounts).includes(name);
  }

  /**
   * Whether writes to `name` are permitted while `state` is active — the second
   * half of a mount grant, beside which states may see it at all.
   *
   * A governed mount is writable here only when all three hold: the host
   * serves it writable, some grant of **this** spec asks `access: read_write`
   * for it (see {@link mountWriteRequested}), and no grant applicable in the
   * state narrowed it to `read`. A bare grant asks for no write: it reaches one
   * only where a grant of the same workflow asks. One assembly serves one mount
   * table to a session and every child it dispatches, so a route is writable
   * when any workflow in the tree asks — and a mount belongs to the workflow
   * that grants it: another spec's `read_write` never widens this one's.
   *
   * Read-only is a restriction, so it behaves like every other restriction in
   * this schema: whichever level asks for it gets it, and no narrower level
   * widens it back. `read_write` on a mount the host serves read-only is
   * therefore inert (reported by `validate`) — the host's posture is the
   * ceiling, not a default to argue with.
   *
   * An ungoverned mount takes the host's posture in every state: it carries no
   * grant to ask for a write, and only an `access: read` narrows it.
   *
   * An authoring mount is written where the host serves it writable and the
   * workflow says `authoring: read_write`. No grant enters into it.
   */
  mountWritable(state: string, name: string, mounts: MountPrefixes): boolean {
    if (!mounts.writable.includes(name)) return false;
    if (isAuthoringMount(name, mounts)) return this.authoringAccess() === "read_write";
    if (this.mountNarrowedToRead(state, name)) return false;
    return !mounts.governed.includes(name) || this.mountWriteRequested(name);
  }

  /** Whether a grant applicable in `state` (its own `mounts.allow`, or `allow_always`) says `access: read` for `name`. */
  mountNarrowedToRead(state: string, name: string): boolean {
    return [
      ...normalizeMountGrants(this.spec.states[state]?.mounts?.allow),
      ...normalizeMountGrants(this.spec.mounts?.allow_always),
    ].some((grant) => grant.mount === name && grant.access === "read");
  }

  /**
   * Whether some grant of this spec asks `access: read_write` for `name`, in
   * `mounts.allow_always` or in any state's `mounts.allow`. Asked of the
   * workflow, not of one state: a bare grant in one state and a `read_write`
   * grant in another both write.
   */
  mountWriteRequested(name: string): boolean {
    if (!this.writeRequestedMounts) {
      this.writeRequestedMounts = new Set(
        this.everyMountGrant()
          .filter((grant) => grant.access === "read_write")
          .map((grant) => grant.mount),
      );
    }
    return this.writeRequestedMounts.has(name);
  }

  /**
   * The governed mounts this workflow grants **anywhere** — in
   * `mounts.allow_always` or in any state's `mounts.allow` — minus what
   * `mounts.forbid_always` denies: the reach of a call on runtime authority (the
   * runtime's own `file` value check). Such a call runs outside every state's
   * surface, so no state's `allow` or `forbid` narrows it, but never outside its
   * own workflow's grants: a governed mount only another workflow in the tree
   * grants stays out of reach, though one table serves both.
   * Declaration order, `allow_always` first, then each state in spec order.
   *
   * The table's authoring mounts follow where the workflow's `authoring` key
   * opens them.
   */
  workflowGrantedMounts(governed: GovernedMounts): string[] {
    const { grantable, authoring } = governedNames(governed);
    const denied = new Set(this.workflowForbiddenMounts());
    const granted = [...new Set(this.everyMountGrant().map((grant) => grant.mount))].filter((name) =>
      grantable.has(name),
    );
    const authored = this.authoringAccess() ? authoring : [];
    return [...granted, ...authored].filter((name) => !denied.has(name));
  }

  /**
   * {@link mountWritable} on workflow scope, for a call on runtime authority. The
   * host's posture is still the ceiling, and a governed mount still needs a grant
   * of this workflow asking `read_write`; only a workflow-wide `access: read` (in
   * `mounts.allow_always`) narrows it, since a state's narrowing is that state's
   * surface. An ungoverned mount takes the host's posture unless the workflow
   * narrows it. An authoring mount takes the workflow's `authoring` key.
   */
  workflowMountWritable(name: string, mounts: MountPrefixes): boolean {
    if (!mounts.writable.includes(name)) return false;
    if (isAuthoringMount(name, mounts)) return this.authoringAccess() === "read_write";
    const narrowed = normalizeMountGrants(this.spec.mounts?.allow_always).some(
      (grant) => grant.mount === name && grant.access === "read",
    );
    if (narrowed) return false;
    return !mounts.governed.includes(name) || this.mountWriteRequested(name);
  }

  /** Every mount grant of this spec: `mounts.allow_always`, then each state's `mounts.allow` in spec order. */
  private everyMountGrant() {
    return [
      ...normalizeMountGrants(this.spec.mounts?.allow_always),
      ...Object.values(this.spec.states).flatMap((state) => normalizeMountGrants(state?.mounts?.allow)),
    ];
  }

  // --- Graph ----------------------------------------------------------------------

  transitionTargets(from: string): string[] {
    return (this.spec.states[from]?.transitions ?? []).map((t) => t.to);
  }

  getTransition(from: string, to: string): MachineTransition | undefined {
    return this.spec.states[from]?.transitions?.find((t) => t.to === to);
  }

  private owners?: Map<string, string>;

  /** The state that owns `name` (lists it in `locks`), the only one that may write it; `undefined` when none does. */
  ownerOf(name: string): string | undefined {
    this.owners ??= new Map(
      Object.entries(this.spec.states).flatMap(([slug, state]) => (state?.locks ?? []).map((v) => [v, slug] as const)),
    );
    return this.owners.get(name);
  }

  /** The state a failed turn routes to (`on_error`), if declared and present. */
  onError(state: string): string | undefined {
    const target = this.spec.states[state]?.on_error;
    return target && this.spec.states[target] ? target : undefined;
  }

  /** A state with no declared outgoing transitions is terminal (ends the run). */
  isTerminal(state: string): boolean {
    return this.transitionTargets(state).length === 0;
  }

  /** A state's type; `agent` when it declares none (or the slug is unknown). */
  stateType(state: string): StateType {
    return this.spec.states[state]?.type ?? "agent";
  }

  /** Whether a state is a human decision state (a person picks the edge). */
  isHumanState(state: string): boolean {
    return this.stateType(state) === "human";
  }

  /** Whether a state is a grader state (an isolated grader subagent decides the edge). */
  isGraderState(state: string): boolean {
    return this.stateType(state) === "grader";
  }

  /** Whether a state is a code state (its `script` decides the edge). */
  isCodeState(state: string): boolean {
    return this.stateType(state) === "code";
  }

  /**
   * Whether a state is **automated** — a grader or a code state: the runtime runs
   * it on entry, with no model call of the session's agent, and it leaves by
   * `archmax_advance` or ends the session by `archmax_raise`.
   */
  isAutomatedState(state: string): boolean {
    const type = this.stateType(state);
    return type === "grader" || type === "code";
  }

  /**
   * The control tools `state` is offered, by its type ({@link STATE_TYPE_TOOLS})
   * — the one answer the kernel's grant, disclosure and an automated state's tool
   * list read.
   */
  controlTools(state: string): ReadonlySet<string> {
    return STATE_TYPE_TOOLS[this.stateType(state)].controls;
  }

  /**
   * States a run can reach: the start states plus everything transitively
   * reachable through transitions and `on_error` routes. A state no start state
   * reaches is dead in the definition, so nothing it declares widens the surface.
   */
  reachableStates(): Set<string> {
    const seen = new Set<string>();
    const queue = this.startStates().map((s) => s.state);
    while (queue.length > 0) {
      const slug = queue.shift()!;
      if (seen.has(slug) || !this.spec.states[slug]) continue;
      seen.add(slug);
      queue.push(...this.transitionTargets(slug));
      const errorTarget = this.onError(slug);
      if (errorTarget) queue.push(errorTarget);
    }
    return seen;
  }

  /**
   * The sibling workflows this machine may delegate to: every
   * `archmax_workflow_<slug>` named in `tools.allow_always` and in the given
   * state's `tools.allow` — or, with no state, in any **reachable** state's.
   * Naming a target in governance *is* declaring the delegation.
   */
  delegationTargets(state?: string): string[] {
    const targets = new Set<string>();
    const collect = (entries: AllowEntry[]) => {
      for (const entry of entries) {
        const { tool } = normalizeAllowEntry(entry);
        const slug = tool ? workflowSlugFromToolName(tool) : undefined;
        if (slug) targets.add(slug);
      }
    };
    collect(this.allowAlwaysEntries());
    for (const slug of state !== undefined ? [state] : this.reachableStates()) {
      collect(this.allowEntries(slug));
    }
    return [...targets].sort();
  }

  /** Run variables this state must have set before it may be left. */
  requiredVariables(state: string): string[] {
    return this.spec.states[state]?.requires ?? [];
  }

  // --- Tool surface ---------------------------------------------------------------

  private allowEntries(state: string): AllowEntry[] {
    return this.spec.states[state]?.tools?.allow ?? [];
  }

  private allowAlwaysEntries(): AllowEntry[] {
    return list(this.spec.tools?.allow_always);
  }

  /**
   * The workflow-wide grant: the declared `tools.allow_always` entries, guards
   * included (an empty list included), or — when the key is absent — the
   * {@link DEFAULT_TOOLS}, unconstrained. A declared list *replaces* the default
   * tools; it never adds to them. A non-list (a spec whose schema failed, which
   * only `validate` builds a machine from) counts as absent. `task` is in it
   * under no circumstances (see {@link TASK_TOOL}).
   */
  private workflowGrant(): NormalizedAllowEntry[] {
    const declared = this.spec.tools?.allow_always;
    if (Array.isArray(declared)) return declared.map(normalizeAllowEntry);
    return [...DEFAULT_TOOLS].map((tool): NormalizedAllowEntry => ({ tool, argMatchers: null }));
  }

  /**
   * Whether the always-open working areas (`scratchpad/` and the offload areas)
   * admit `tool` in `state` whatever its granting entry narrows: a host
   * `essentialTools` tool, or a default tool some effective entry of the state
   * names, guarded or not — the areas stay open under a narrowing entry. A
   * default tool the state is not granted gets nothing from them, so they never
   * make a withheld tool callable; any other tool is left to the state's grant.
   */
  opensWorkingAreas(state: string, tool: string): boolean {
    if (this.extraEssential.has(tool)) return true;
    if (!DEFAULT_TOOLS.has(tool)) return false;
    return this.effectiveEntries(state).some((entry) => entry.tool === tool);
  }

  /**
   * Whether some declared state discloses `tool` — granted there and not denied
   * by name. Decided once per composition, for guidance that belongs in the
   * static prompt only when the tool can be offered at all (`write_todos`).
   */
  grantsAnywhere(tool: string): boolean {
    return Object.keys(this.spec.states).some((state) => this.disclosedTools(state).has(tool));
  }

  /**
   * Every denial entry that applies in `state`: the workflow's `forbid_always`
   * followed by the state's own `forbid`. Order is presentational only — both
   * block, and a denial is evaluated ahead of every grant.
   */
  forbidEntries(state: string): ForbidEntry[] {
    // `validate` builds a machine from a spec whose schema may have failed, so a
    // key can hold anything here; a non-list is nothing rather than a crash.
    return [...list(this.spec.tools?.forbid_always), ...list(this.spec.states[state]?.tools?.forbid)];
  }

  /**
   * The entries that govern `state`, in precedence order — the one derivation
   * enforcement and disclosure both read. A tool is decided by exactly one tier:
   * the state's own entries when they name it (the narrower constraint, which
   * also grants a default tool a declared `allow_always` omits); else the
   * workflow-wide grant ({@link workflowGrant}); else the host's
   * `essentialTools`, unconstrained. The last two never name the same tool — a
   * workflow-wide entry for a host tool is inert — so their order is only the
   * order a block message lists them in. A tool the state's type withholds
   * ({@link STATE_TYPE_TOOLS}) is granted by no entry, own or workflow-wide.
   */
  private effectiveEntries(state: string): NormalizedAllowEntry[] {
    const withheld = STATE_TYPE_TOOLS[this.stateType(state)].withheld;
    const offered = (tool: string | undefined) => !(tool && withheld.has(tool));
    const own = this.allowEntries(state).map(normalizeAllowEntry).filter((e) => offered(e.tool));
    const mentioned = new Set(own.map((e) => e.tool));
    const workflow = this.workflowGrant().filter(
      (e) => e.tool && offered(e.tool) && !mentioned.has(e.tool) && !this.extraEssential.has(e.tool),
    );
    const host = [...this.extraEssential]
      .filter((tool) => !mentioned.has(tool))
      .map((tool): NormalizedAllowEntry => ({ tool, argMatchers: null }));
    return [...own, ...workflow, ...host];
  }

  /**
   * Whether a tool call is statically permitted in `state`. Closed by default:
   * the state type's controls pass ({@link controlTools}); otherwise some
   * effective entry must name the tool and match its arguments.
   */
  checkAllowed(
    state: string,
    tool: string,
    args: Record<string, unknown>,
    ctx?: GuardContext,
  ): boolean {
    if (this.controlTools(state).has(tool)) return true;
    return this.effectiveEntries(state).some(
      (entry) => {
        if (entry.tool !== tool) return false;
        if (!this.connectionMatches(entry, tool, args, "grant")) return false;
        const onUnresolved = (failure: GuardResolutionFailure) => ctx?.onUnresolved?.(failure);
        if (!entry.fromPaths) {
          const kinds = { pathArgs: pathArgNamesOf(tool, this.toolPaths(tool)), side: "grant" } as const;
          return argsSatisfy(entry.argMatchers, args, ctx?.variables, onUnresolved, kinds);
        }
        // An unresolvable reference grants nothing.
        return pathGuardMatches(entry, this.pathValues(tool, args), "every", ctx?.variables, onUnresolved) === true;
      },
    );
  }

  /**
   * The tool names offered while `state` is active — to the session's agent in
   * an agent state, to the grader in a grader state, to the script in a code
   * state: every tool an effective entry names plus the state type's controls
   * (`archmax_advance` omitted for a terminal state, where every call to it
   * would be rejected), minus the tools denied here by name. Name-level only —
   * argument enforcement stays with the kernel at call time.
   */
  disclosedTools(state: string): Set<string> {
    const disclosed = new Set<string>();
    for (const { tool } of this.effectiveEntries(state)) if (tool) disclosed.add(tool);
    // Every other control is offered in terminal states too: restarting,
    // parking for a reply, failing, and the run's working memory all still
    // apply once a run has answered.
    for (const tool of this.controlTools(state)) {
      if (tool !== ADVANCE_TOOL || !this.isTerminal(state)) disclosed.add(tool);
    }
    // A bare denial removes the tool from the model's picture entirely; a
    // guarded one (`{ tool: write_file, paths: [...] }`) denies only some calls,
    // so the tool stays disclosed and the kernel refuses the call — the same
    // rule the grant side follows for a guarded allow entry.
    for (const entry of this.forbidEntries(state)) {
      const normalized = normalizeAllowEntry(entry);
      const { tool } = normalized;
      if (!tool || !this.deniesByName(normalized)) continue;
      if (tool !== FORBID_ANY_TOOL) disclosed.delete(tool);
      else for (const name of disclosed) if (name !== ADVANCE_TOOL) disclosed.delete(name);
    }
    return disclosed;
  }

  private renderEntry(entry: NormalizedAllowEntry): string {
    const { tool } = entry;
    const argMatchers = pathMatchers(entry, tool ? this.pathArgs(tool) : []);
    const argument = tool ? this.connectionArgument(tool) : undefined;
    const connection = argument !== undefined && entry.connection !== undefined ? [`${argument}=${entry.connection}`] : [];
    if (!argMatchers && connection.length === 0) return tool ?? "";
    const parts = [
      ...connection,
      ...Object.entries(argMatchers ?? {}).map(([name, globs]) => `${name}=${globs.join("|")}`),
    ].join(", ");
    return `${tool}(${parts})`;
  }

  /**
   * Model-facing description of what `checkAllowed` enforces in a state: the
   * effective entries in precedence order, minus any tool denied here by name,
   * then the always-allowed controls the state discloses. A denial that leaves
   * the tool usable for other arguments (a guarded entry) leaves it listed —
   * the same line disclosure draws — so the model's picture matches enforcement
   * either way.
   */
  describeAllowed(state: string): string {
    const denied = new Set<string>();
    for (const entry of this.forbidEntries(state)) {
      const normalized = normalizeAllowEntry(entry);
      if (normalized.tool && this.deniesByName(normalized)) denied.add(normalized.tool);
    }
    const parts = this.effectiveEntries(state)
      .filter(({ tool }) => !tool || !denied.has(tool))
      .map((entry) => this.renderEntry(entry));
    const disclosed = this.disclosedTools(state);
    for (const tool of this.controlTools(state)) if (disclosed.has(tool)) parts.push(tool);
    return parts.join(", ");
  }

  /**
   * Model-facing lines describing the argument constraints that bind in a
   * state, rendered through the same resolver the kernel enforces with so an
   * unresolved reference is shown as unresolved-and-named rather than as a
   * placeholder the model might pass literally. Empty when none bind.
   */
  describeArgConstraints(state: string, variables: VariableStore = {}): string[] {
    const lines: string[] = [];
    for (const entry of this.effectiveEntries(state)) {
      const { tool } = entry;
      const argMatchers = tool ? pathMatchers(entry, this.pathArgs(tool)) : null;
      if (!tool || !argMatchers) continue;
      const constraints = Object.entries(argMatchers)
        .map(([name, globs]) => {
          const rendered = globs.map((g) => describeGlob(g, variables));
          return rendered.length > 1
            ? `${name} must match one of: ${rendered.map((g) => `'${g}'`).join(", ")}`
            : `${name} must match '${rendered[0]}'`;
        })
        .join(" and ");
      lines.push(`- ${tool}: ${constraints}`);
    }
    return lines;
  }

  // --- Triggers -------------------------------------------------------------------

  /**
   * Every trigger the spec declares, read from the states that declare them —
   * computed once per machine.
   */
  triggerBindings(): Map<string, TriggerBinding> {
    this.bindingsCache ??= triggerBindings(this.spec);
    return this.bindingsCache;
  }

  /** The declared start states as `{ trigger, state }` pairs, in declaration order. */
  startStates(): { trigger: string; state: string }[] {
    return [...this.triggerBindings().values()].map((binding) => ({
      trigger: binding.id,
      state: binding.entry,
    }));
  }

  /**
   * The state a trigger enters, or `undefined` for an id no state declares.
   * `manual` is the one entry for every ingress — the CLI, an SDK invocation
   * naming no trigger, a host firing that names it, and a delegation.
   */
  startStateForTrigger(id: string): string | undefined {
    return this.triggerBindings().get(id)?.entry;
  }

  /** The session path declared for a trigger, if it declares one. */
  sessionPathForTrigger(id: string): SessionPath | undefined {
    return this.triggerBindings().get(id)?.session;
  }

  /**
   * The host-resolved `message:` declaration for a trigger: the parsed path,
   * `false` for "firings carry no message", or `undefined` when undeclared.
   */
  messagePathForTrigger(id: string): SessionPath | false | undefined {
    return this.triggerBindings().get(id)?.message;
  }

  /** The host-resolved `connection:` slug declared for a trigger, if any. */
  connectionForTrigger(id: string): string | undefined {
    return this.triggerBindings().get(id)?.connection;
  }

  /** The run variables a firing of this trigger must supply, if declared. */
  requiresForTrigger(id: string): string[] | undefined {
    return this.triggerBindings().get(id)?.requires;
  }

  /**
   * The run variables a run started through this trigger guarantees are set when
   * it completes, if declared — the only variables that cross a sub-run boundary
   * upward.
   */
  returnsForTrigger(id: string): string[] | undefined {
    return this.triggerBindings().get(id)?.returns;
  }

  /**
   * A trigger's whole signature, normalized: its caller-facing `description` and
   * both lists as `{ name, type?, description? }` entries in declaration order;
   * `undefined` for an id no state declares. The reading `signatureForTrigger`
   * gives over the spec, computed once per trigger.
   */
  signatureForTrigger(id: string): TriggerSignature | undefined {
    if (!this.signatureCache.has(id)) this.signatureCache.set(id, signatureForTrigger(this.spec, id));
    return this.signatureCache.get(id);
  }
}
