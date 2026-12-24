import {
  ADVANCE_TOOL,
  DEFAULT_TOOLS,
  HARNESS_CONTROL_TOOLS,
  EVAL_TOOL,
  SET_VARIABLES_TOOL,
  TASK_TOOL,
} from "../machine/tool-names.js";
import type { WorkflowMachine } from "../machine/machine.js";
import { connectionOf } from "../machine/tool-connections.js";
import type { ForbidEntry } from "../machine/types.js";
import { FORBID_ANY_TOOL } from "../machine/spec-schema.js";
import {
  argsSatisfy,
  normalizeAllowEntry,
  pathGuardMatches,
  type GuardResolutionFailure,
  type NormalizedAllowEntry,
} from "../machine/allow.js";
import {
  BUILT_IN_TOOL_PATH_TABLE,
  declaredPathsOf,
  malformedPathArgs,
  MUTATING_ACCESSES,
  OFFLOAD_ACCESSES,
  pathArgNamesOf,
  pathValuesOf,
  SCRATCHPAD_ACCESSES,
  type DeclaredPath,
  type ToolPaths,
} from "../machine/tool-paths.js";
import type { VariableStore } from "../machine/variables.js";
import { canonicalizeRelPath, pathFormProblem } from "../core/workspace.js";
import {
  classifyWorkspacePath,
  isAuthoringMount,
  mountNameOf,
  SESSION_INTERNAL_DIRS,
  SESSION_OFFLOAD_DIRS,
  SESSION_OPEN_DIR,
} from "../core/zones.js";
import { NO_MOUNTS, type MountPrefixes } from "../core/mounts.js";
import { NO_SKILLS, skillOfPath, type SkillPrefixes } from "../core/skills.js";
import { authoringPlanePrefix, describeAuthoringPrefix } from "../core/mounts.js";

/**
 * The decision kernel: a single pure, synchronous function that produces every
 * governance verdict from the machine spec, a snapshot of checkpointed workflow
 * state, and a proposed action — a tool call or a transition. Effectful work
 * (running a code state's script, a grader) happens elsewhere and asks the
 * kernel about each call and move it makes, so runtime enforcement and static
 * validation share one code path.
 */

export type VerdictDecision = "allow" | "block";

export interface Verdict {
  decision: VerdictDecision;
  /**
   * A block the agent cannot recover from by retrying: the harness could not
   * evaluate the declared governance at all. The middleware ends the turn as a
   * failure (routed by `on_error`) rather than returning a retryable error.
   * Absent means an ordinary, recoverable block.
   */
  terminal?: boolean;
  /** Stable identifier for the rule that produced this verdict (for diagnostics/tests). */
  ruleId: string;
  /** Human-readable explanation, present on `block`. */
  reason?: string;
  /** Tool-call blocks: whether the block should surface as a warn-level event. */
  warn?: boolean;
}

/**
 * Who initiated a tool call, which decides the authority it runs on:
 *
 *  - `agent` (the default): a model's call — the session's agent in an agent
 *    state, the grader in a grader state;
 *  - `script`: a programmatic call from a sandbox script — the agent's
 *    `archmax_eval`/`archmax_run`, or a code state's script — governed exactly as
 *    a model's call in the same state;
 *  - `runtime`: the runtime's own read of a `file` value, on runtime authority:
 *    outside the active state's surface — its allow and forbid lists, its skill
 *    and mount grants — but held to its workflow's mount grants, its
 *    workflow-wide denials and every safety rule. No script or model ever runs
 *    on it.
 */
export type ToolCallOrigin = "agent" | "script" | "runtime";

export type ProposedAction =
  | {
      kind: "tool-call";
      state: string;
      tool: string;
      args: Record<string, unknown>;
      /** Defaults to `agent` when absent. */
      origin?: ToolCallOrigin;
      /**
       * Whether the call was made during a **reply-only turn** — the run parked,
       * the model owing one text reply. Supplied by the caller that knows which
       * turn it is in; absent means an ordinary turn.
       */
      replyOnly?: boolean;
      /**
       * The session the call runs in, whose store folder is the workspace root.
       * Supplied by the caller that knows it; a tool path naming it as its
       * first segment is then refused ({@link sessionFolderRule}).
       */
      sessionId?: string;
    }
  | {
      kind: "transition";
      from: string;
      to: string;
      reason?: string;
    };

/** The variables a state still owes before it may be left — its `requires` minus what is set. */
export function unmetRequirements(required: string[], store: VariableStore): string[] {
  return required.filter((name) => store[name] === undefined);
}

/** Read-only context a governance rule may consult. */
export interface RuleApi {
  machine: WorkflowMachine;
  /**
   * The run's variables, so a guard's `${{name}}` references resolve. Absent,
   * every reference is unresolvable and fails closed: the guard blocks.
   */
  variables?: VariableStore;
  /**
   * The workspace's resolved mount keys, supplied by the caller — the kernel
   * holds no list of authored directory names. Absent, no path classifies as
   * authored, which is safe because read-only mounts refuse writes themselves.
   */
  mountPrefixes?: MountPrefixes;
  /**
   * The workspace's resolved skill bundles (slug → bundle prefix), supplied by
   * the caller. Absent or empty, no path lands inside a bundle and
   * {@link skillRule} never fires.
   */
  skills?: SkillPrefixes;
}

/**
 * A single governance rule: a pure function over a proposed action that either
 * returns a {@link Verdict} (its opinion) or `null` (abstain). The kernel folds
 * the ordered rule pipeline and the first non-null verdict wins; when every rule
 * abstains the default is allow.
 */
export type GovernanceRule = (action: ProposedAction, api: RuleApi) => Verdict | null;

/**
 * Tools an **agent state's** scripts (`archmax_eval`, `archmax_run`) may never
 * invoke through programmatic tool calling (PTC): every harness control tool
 * (including both sandbox entry points, so sandboxed code cannot re-enter the
 * sandbox) plus a bare `eval`. Moving the machine and writing its variables is
 * the model's own governed decision there; the script reads the variables via
 * `args.variables`. A code state is the exception by construction: its script
 * *is* the state, so it is handed its state's controls as its own tools.
 */
export const PTC_EXCLUDED_TOOLS: ReadonlySet<string> = new Set<string>([
  ...HARNESS_CONTROL_TOOLS,
  "eval",
]);

const EVAL_BLOCK_MESSAGE =
  `[workflow] BLOCKED: an unnamespaced \`eval\` tool is never governed — use ` +
  `\`${EVAL_TOOL}\`, the runtime's own code interpreter.`;

const TASK_BLOCK_MESSAGE =
  `[workflow] BLOCKED: \`task\` is Deep Agents' subagent dispatch, not a tool a state may call. ` +
  `To delegate work to another process, use the workflow's declared \`archmax_workflow_<slug>\` ` +
  `tool; work is graded by a grader state the workflow declares, never by you.`;

const ALLOW: Verdict = { decision: "allow", ruleId: "allow" };

type ToolCallAction = Extract<ProposedAction, { kind: "tool-call" }>;

/**
 * The workspace paths a call names, from the tool's declared path arguments
 * (`machine/tool-paths.ts`). Every path rule reads this, so a tool is governed
 * by what it declares — a built-in, a runtime file operation and a host tool
 * alike — and a call naming several paths is refused when any one is.
 */
function pathsOf(action: ToolCallAction, api: RuleApi): DeclaredPath[] {
  return declaredPathsOf(action.tool, toolPathsOf(action.tool, api), action.args);
}

/** A tool's declaration: the machine's table, else the built-ins (a rule run without a machine). */
function toolPathsOf(tool: string, api: Partial<RuleApi>): ToolPaths | undefined {
  return api.machine ? api.machine.toolPaths(tool) : BUILT_IN_TOOL_PATH_TABLE.get(tool);
}

/**
 * How a refusal names the call: `'write_file' on 'x'`, and for a tool declaring
 * several paths, which argument it was — `'copy_file' on 'x' (destination)`.
 */
function subject(action: ToolCallAction, path: DeclaredPath, api: RuleApi): string {
  return `'${action.tool}' on ${pathLabel(action, path, api)}`;
}

/** One path of a call, named with its argument when the tool declares several. */
function pathLabel(action: ToolCallAction, path: DeclaredPath, api: RuleApi): string {
  const several = Object.keys(toolPathsOf(action.tool, api) ?? {}).length > 1;
  return `'${path.path}'${several ? ` (${path.arg})` : ""}`;
}

/**
 * Canonicalize a tool `file_path` argument to the single workspace-relative
 * form the backend resolves, so no zone decision can be dodged with a `./` or
 * `..` prefix. Traversal that escapes the root keeps its leading `..`, which
 * lands in no governed zone (and is separately refused by the backend).
 */
function normalizeZonePath(path: string): string {
  return canonicalizeRelPath(path).path;
}

/**
 * Whether a workspace-relative path targets the read-only authored zone (an
 * authored mount or an authored root file), via the shared table in
 * `core/zones.ts` so runtime, mount routing, and validation agree.
 */
export function isReadOnlyZonePath(path: string, mounts?: MountPrefixes): boolean {
  return classifyWorkspacePath(path, mounts) === "authored";
}

/** The `not allowed in this state` block verdict shared by the tool-governance rules. */
function notAllowedVerdict(
  machine: WorkflowMachine,
  state: string,
  tool: string,
  args: Record<string, unknown>,
): Verdict {
  const target = typeof args.file_path === "string" ? ` on '${args.file_path}'` : "";
  const toHint = typeof args.to === "string" ? ` (to='${args.to}')` : "";
  // A terminal state has no outgoing transitions, so telling the agent to call
  // the advance tool there invites a retry loop. Direct it to just finish.
  const closingHint = machine.isTerminal(state)
    ? `This state ends automatically once you finish — do not call ${ADVANCE_TOOL}.`
    : `Complete the current state's work and call ${ADVANCE_TOOL} when ready to move on.`;
  const reason =
    `[workflow] BLOCKED: '${tool}'${target}${toHint} is not allowed in state '${state}'.\n` +
    `Allowed in '${state}': ${machine.describeAllowed(state)}.\n` +
    connectionHint(machine, state, tool, args) +
    closingHint;
  return { decision: "block", ruleId: "tool.not-allowed", reason, warn: true };
}

/**
 * For a tool that takes a connection, called through none the state grants it through: which
 * connections it does, so the next call can name one. Empty otherwise.
 */
function connectionHint(machine: WorkflowMachine, state: string, tool: string, args: Record<string, unknown>): string {
  const argument = machine.connectionArgument(tool);
  const granted = machine.grantedConnections(state, tool);
  if (argument === undefined || granted.length === 0) return "";
  const named = connectionOf(args, argument);
  if (typeof named === "string" && granted.includes(named)) return "";
  const list = granted.map((connection) => `'${connection}'`).join(", ");
  return named === undefined
    ? `'${tool}' runs through ${list} in '${state}': name one in its '${argument}' argument.\n`
    : `'${tool}' runs through ${list} in '${state}', not '${String(named)}'.\n`;
}

/**
 * Safety rule: during a reply-only turn no tool call succeeds. A parked run may
 * speak, never act. The turn is handed the parked state's tool list, because a
 * provider may refuse tool history without tool definitions, so this rule is
 * what keeps that list inert. Evaluated ahead of every other rule because
 * the control tools, `allow_always`, and the always-open scratchpad would each
 * otherwise permit exactly the acting this forbids.
 */
const replyOnlyRule: GovernanceRule = (action) => {
  if (action.kind !== "tool-call" || action.replyOnly !== true) return null;
  return {
    decision: "block",
    ruleId: "tool.reply-only",
    reason:
      `[workflow] BLOCKED: '${action.tool}' cannot run — this run is parked and a person is ` +
      `deciding what happens next. Reply to them in text; you cannot act until the run resumes.`,
    warn: true,
  };
};

/**
 * Safety rule: a tool named bare `eval` is always blocked — the harness's own
 * interpreter is `archmax_eval`; an unnamespaced one is not the tool governance
 * reasons about. Non-overridable — evaluated ahead of any custom rule.
 */
const evalBlockRule: GovernanceRule = (action) => {
  if (action.kind !== "tool-call" || action.tool !== "eval") return null;
  return { decision: "block", ruleId: "tool.eval", reason: EVAL_BLOCK_MESSAGE, warn: false };
};

/**
 * Safety rule: `task` is never callable. Deep Agents registers it whatever the
 * assembly passes; that is not a grant. Non-overridable, so no state entry,
 * `allow_always` or consumer rule can re-open it — which is why disclosure
 * withholding it and this rule refusing it are two independent gates on the
 * same fact.
 */
const taskBlockRule: GovernanceRule = (action) => {
  if (action.kind !== "tool-call" || action.tool !== TASK_TOOL) return null;
  return { decision: "block", ruleId: "tool.ungrantable", reason: TASK_BLOCK_MESSAGE, warn: false };
};

/**
 * Safety rule: writes into the read-only authored zone are always blocked.
 * Non-overridable — evaluated ahead of any custom rule.
 */
const readOnlyZoneRule: GovernanceRule = (action, api) => {
  if (action.kind !== "tool-call") return null;
  for (const path of pathsOf(action, api)) {
    if (!MUTATING_ACCESSES.has(path.access) || !isReadOnlyZonePath(path.path, api.mountPrefixes)) continue;
    const rel = normalizeZonePath(path.path);
    // The mount itself, so a nested key is named as authored (`catalogs/eu`)
    // rather than by the segment it happens to sit under.
    const mount = mountNameOf(rel, api.mountPrefixes) ?? rel.split("/")[0];
    return {
      decision: "block",
      ruleId: "zone.read-only",
      reason:
        `[workflow] BLOCKED: ${subject(action, path, api)} targets a read-only ` +
        `mount ('${mount}'). Authored content is mounted read-only — write your files under ` +
        `'${SESSION_OPEN_DIR}/…' (persisted per-session in the session store).`,
      warn: true,
    };
  }
  return null;
};

/**
 * Safety rule: the harness-internal run areas (`checkpoints/`, `artifacts/`,
 * `_specs/`) are not addressable by agent tools at all — not read, not written.
 * They hold the runtime's own bookkeeping for the run being executed.
 */
const runtimeInternalRule: GovernanceRule = (action, api) => {
  if (action.kind !== "tool-call") return null;
  const path = pathsOf(action, api).find((p) => classifyWorkspacePath(p.path) === "run-internal");
  if (!path) return null;
  return {
    decision: "block",
    ruleId: "zone.runtime-internal",
    reason:
      `[workflow] BLOCKED: ${subject(action, path, api)} targets a harness-internal run ` +
      `area (${SESSION_INTERNAL_DIRS.map((d) => `'${d}/'`).join(", ")}). These hold the runtime's ` +
      `own bookkeeping and are not part of your workspace — use '${SESSION_OPEN_DIR}/…' for ` +
      `your own files.`,
    warn: true,
  };
};

/**
 * Safety rule: the context-offload areas are runtime-owned. Deep Agents writes
 * evicted content there and hands the model the path, so reads are permitted
 * (see {@link runOpenAccessRule}) but an agent-initiated write is refused.
 */
const runtimeManagedRule: GovernanceRule = (action, api) => {
  if (action.kind !== "tool-call") return null;
  const path = pathsOf(action, api).find(
    (p) => MUTATING_ACCESSES.has(p.access) && classifyWorkspacePath(p.path) === "run-offload",
  );
  if (!path) return null;
  return {
    decision: "block",
    ruleId: "zone.runtime-managed",
    reason:
      `[workflow] BLOCKED: ${subject(action, path, api)} targets a runtime-owned area ` +
      `(${SESSION_OFFLOAD_DIRS.map((d) => `'${d}/'`).join(", ")}), where the runtime offloads ` +
      `oversized context. You may read those files; write your own under '${SESSION_OPEN_DIR}/…'.`,
    warn: true,
  };
};

/**
 * Safety rule: a skill bundle the acting state does not enable is unreachable.
 * The enforcement half of skill governance (declared by `skills.allow` at the
 * spec root and on a state): binds every declared path of every call, whatever
 * its access, so a disabled capability can be neither read, listed, searched,
 * written, removed, nor executed.
 *
 * Non-overridable: evaluated with the safety rules, ahead of `policy`, consumer
 * rules, and the per-state `allow` default, so no declaration can reach into a
 * capability the state was not given; a `tools.allow` entry may only narrow
 * *within* the enabled set. `script` origin is bound (model authority); a
 * `runtime`-origin call runs on runtime authority, outside the enabled set,
 * and is held only to its workflow's own `skills.forbid_always`
 * ({@link runtimeSkillVerdict}).
 */
const skillRule: GovernanceRule = (action, api) => {
  if (action.kind !== "tool-call") return null;
  const skills = api.skills ?? NO_SKILLS;
  if (skills.length === 0) return null;
  const verdictOf = action.origin === "runtime" ? runtimeSkillVerdict : skillVerdict;
  for (const path of pathsOf(action, api)) {
    const verdict = verdictOf(action, path, api, skills);
    if (verdict) return verdict;
  }
  return null;
};

/**
 * {@link skillRule} for one path of a call on runtime authority: the runtime reads
 * any bundle whatever the enabled set, except one its workflow's
 * `skills.forbid_always` denies. A state's `skills.forbid` does not bind it.
 */
function runtimeSkillVerdict(
  action: ToolCallAction,
  path: DeclaredPath,
  api: RuleApi,
  skills: SkillPrefixes,
): Verdict | null {
  const slug = skillOfPath(path.path, skills);
  if (slug == null || !api.machine.workflowForbiddenSkills().includes(slug)) return null;
  return {
    decision: "block",
    ruleId: "skill.forbidden",
    reason:
      `[workflow] BLOCKED: ${subject(action, path, api)} belongs to the skill '${slug}', which ` +
      `'skills.forbid_always' denies in every state. A denial beats every grant.`,
    warn: true,
  };
}

/** {@link skillRule} for one of a call's paths. */
function skillVerdict(
  action: ToolCallAction,
  path: DeclaredPath,
  api: RuleApi,
  skills: SkillPrefixes,
): Verdict | null {
  const { state } = action;
  const on = subject(action, path, api);
  const slug = skillOfPath(path.path, skills);
  if (slug == null) return null;
  const enabled = api.machine.enabledSkills(
    state,
    skills.map((skill) => skill.slug),
  );
  if (enabled.includes(slug)) return null;
  // A slug a list *denies* is a different mistake from one nothing granted: say
  // which, so an author is not sent looking for a grant they in fact wrote.
  const denial = api.machine.skillDenial(state, slug);
  const enabledHere =
    enabled.length > 0
      ? `Skills enabled here: ${enabled.join(", ")}.`
      : `No skill is enabled in this state.`;
  if (denial) {
    return {
      decision: "block",
      ruleId: "skill.forbidden",
      reason:
        `[workflow] BLOCKED: ${on} belongs to the skill '${slug}', which ` +
        `${denial === "workflow" ? "'skills.forbid_always' denies in every state" : `state '${state}' forbids`}. ` +
        `A denial beats every grant. ${enabledHere}`,
      warn: true,
    };
  }
  return {
    decision: "block",
    ruleId: "skill.not-allowed",
    reason:
      `[workflow] BLOCKED: ${on} belongs to the skill '${slug}', which is ` +
      `not enabled in state '${state}'. ` +
      enabledHere,
    warn: true,
  };
}

/**
 * Safety rule: a mount the acting state does not have is unreachable.
 *
 * The enforcement half of mount governance (declared by `mounts.allow` at the
 * spec root and on a state), and the mirror of {@link skillRule}: it binds every
 * declared path of every call, so a mount the state cannot see can be neither
 * read, listed, searched, written, removed, nor executed from.
 *
 * Two kinds of mount, one rule. A **governed** mount (`MountSpec.governed`) is
 * closed by default: reachable only where `enabledMounts` names it. An
 * **ungoverned** mount is open in every state, so only a `forbid` takes it away.
 * The refusal distinguishes the two causes, because a name a list *denies* is a
 * different mistake from one nothing enabled.
 *
 * A mount the state *does* have is still refused a **write** when a grant
 * narrowed it to `access: read` (`mount.read-only`) — the second half of a mount
 * grant, beside which states may see it at all. Only a mount the host declared
 * writable ever reaches that branch: the zone rules refuse a write into a
 * host-read-only mount first, and say so as `zone.read-only`.
 *
 * Evaluated after the zone rules, so a *write* into a hidden read-only mount is
 * refused as read-only — the more useful reason — whether or not the state has
 * the mount. Non-overridable. A `runtime`-origin call runs on runtime
 * authority, so it is decided on its **workflow**'s grants instead of the
 * state's ({@link runtimeMountVerdict}): outside the state's surface, never
 * outside the workflow's.
 *
 * An **authoring** mount (`MountSpec.authoring`) is governed by a key of its
 * own: reachable only in a workflow whose spec says `authoring`, written only
 * where that key says `read_write`, on either authority. No grant opens it.
 */
const mountRule: GovernanceRule = (action, api) => {
  if (action.kind !== "tool-call") return null;
  const verdictOf = action.origin === "runtime" ? runtimeMountVerdict : mountVerdict;
  for (const path of pathsOf(action, api)) {
    const verdict = verdictOf(action, path, api);
    if (verdict) return verdict;
  }
  return null;
};

/**
 * {@link mountRule} for one path of a call on runtime authority. One table serves
 * a session and every child it dispatches, so it holds mounts other workflows in
 * the tree grant: the runtime reads a governed mount only where some grant of
 * its own workflow names it, in any state, and writes it only where the
 * workflow asks to. The workflow's own `mounts.forbid_always` binds it; a state's
 * `mounts.allow`, `mounts.forbid` and `access: read` do not. An authoring mount
 * is decided the same way, on the workflow's `authoring` key.
 */
function runtimeMountVerdict(action: ToolCallAction, path: DeclaredPath, api: RuleApi): Verdict | null {
  const mounts = api.mountPrefixes ?? NO_MOUNTS;
  const on = subject(action, path, api);
  const name = mountNameOf(normalizeZonePath(path.path), mounts);
  if (name == null) return null;
  if (api.machine.workflowForbiddenMounts().includes(name)) {
    return {
      decision: "block",
      ruleId: "mount.forbidden",
      reason:
        `[workflow] BLOCKED: ${on} is under the mount '${name}', which ` +
        `'mounts.forbid_always' denies in every state. A denial beats every grant.`,
      warn: true,
    };
  }
  const authoring = isAuthoringMount(name, mounts);
  // Closed by default for either kind, whatever a hand-built table lists as governed.
  const closed = authoring || mounts.governed.includes(name);
  if (closed && !api.machine.workflowGrantedMounts(mounts).includes(name)) {
    return {
      decision: "block",
      ruleId: "mount.not-allowed",
      reason: authoring
        ? `[workflow] BLOCKED: ${on} is under the mount '${name}', which holds the workspace this ` +
          `agent is authored in. Only a workflow whose spec says 'authoring' reaches it.`
        : `[workflow] BLOCKED: ${on} is under the mount '${name}', which no grant of this ` +
          `workflow names. The runtime reaches a governed mount only where its workflow grants ` +
          `it, in 'mounts.allow_always' or a state's 'mounts.allow'.`,
      warn: true,
    };
  }
  if (!MUTATING_ACCESSES.has(path.access) || api.machine.workflowMountWritable(name, mounts)) return null;
  return {
    decision: "block",
    ruleId: "mount.read-only",
    reason:
      `[workflow] BLOCKED: ${on} targets the mount '${name}', which this workflow may read ` +
      `but not write ` +
      (authoring
        ? `('authoring: read').`
        : `(no grant of it asks for 'access: read_write', or 'mounts.allow_always' ` +
          `narrows it to 'access: read').`),
    warn: true,
  };
}

/** {@link mountRule} for one of a call's paths. */
function mountVerdict(action: ToolCallAction, path: DeclaredPath, api: RuleApi): Verdict | null {
  const mounts = api.mountPrefixes ?? NO_MOUNTS;
  const { state } = action;
  const on = subject(action, path, api);
  const name = mountNameOf(normalizeZonePath(path.path), mounts);
  if (name == null) return null;
  const authoring = isAuthoringMount(name, mounts);
  if (api.machine.mountReachable(state, name, mounts)) {
    // Reachable, but perhaps read-only *here*: a grant may narrow a writable
    // mount to reads without hiding it, and a governed mount is written only
    // where a grant of this workflow asks to write it. The zone rule has
    // already refused a write into a mount the host serves read-only, so this
    // only ever fires on one the host declared writable.
    if (!MUTATING_ACCESSES.has(path.access) || api.machine.mountWritable(state, name, mounts)) return null;
    const why = authoring
      ? "('authoring: read')"
      : api.machine.mountNarrowedToRead(state, name)
        ? "('access: read')"
        : "(no grant of this workflow asks for 'access: read_write' on it)";
    return {
      decision: "block",
      ruleId: "mount.read-only",
      reason:
        `[workflow] BLOCKED: ${on} targets the mount '${name}', which state ` +
        `'${state}' may read but not write ${why}. Write your files under ` +
        `'${SESSION_OPEN_DIR}/…' instead.`,
      warn: true,
    };
  }
  const denial = api.machine.mountDenial(state, name);
  const enabled = api.machine.enabledMounts(state, mounts);
  const enabledHere =
    enabled.length > 0
      ? `Mounts available here: ${enabled.join(", ")}.`
      : `This state has no governed mount.`;
  if (denial) {
    return {
      decision: "block",
      ruleId: "mount.forbidden",
      reason:
        `[workflow] BLOCKED: ${on} is under the mount '${name}', which ` +
        `${denial === "workflow" ? "'mounts.forbid_always' denies in every state" : `state '${state}' forbids`}. ` +
        `A denial beats every grant. ${enabledHere}`,
      warn: true,
    };
  }
  return {
    decision: "block",
    ruleId: "mount.not-allowed",
    reason:
      `[workflow] BLOCKED: ${on} is under the mount '${name}', which state ` +
      `'${state}' does not have. ` +
      (authoring
        ? `It holds the workspace this agent is authored in, and only a workflow whose spec says ` +
          `'authoring' reaches it. `
        : `The path exists; this state was not given it. `) +
      enabledHere,
    warn: true,
  };
}

/**
 * An **ancestor's** `mounts.forbid_always`, as rules the descendant inherits.
 * The mount twin of {@link compileForbiddenSkillRules}: a child machine resolves
 * its own enabled set and cannot see a caller's denial, so the denial travels as
 * a rule — any path under one of those mounts is refused, whatever the child
 * granted itself, and the refusal names the workflow that denied it.
 *
 * A workflow-wide denial binds the runtime's own reads too, so this rule binds
 * the `runtime` origin as well.
 */
export function compileForbiddenMountRules(
  names: readonly string[],
  source: string,
): GovernanceRule[] {
  if (names.length === 0) return [];
  const denied = new Set(names);
  return [
    (action, api) => {
      if (action.kind !== "tool-call") return null;
      const mounts = api.mountPrefixes ?? NO_MOUNTS;
      let name: string | null = null;
      const path = pathsOf(action, api).find((p) => {
        name = mountNameOf(normalizeZonePath(p.path), mounts);
        return name != null && denied.has(name);
      });
      if (!path || name == null) return null;
      return {
        decision: "block",
        ruleId: "mount.forbidden",
        reason:
          `[workflow] BLOCKED: ${subject(action, path, api)} is under the mount '${name}', which ` +
          `workflow '${source}' denies in every state it delegates to ` +
          `(mounts.forbid_always). A denial beats every grant.`,
        warn: true,
      };
    },
  ];
}

/**
 * One workflow's **workflow-wide** denials, as rules a descendant inherits:
 * `tools.forbid_always`, `skills.forbid_always` and `mounts.forbid_always`,
 * named with the workflow that declared them. A per-state `forbid` is not
 * inherited — it governs that state's turns, not a child session — and neither
 * is any grant. Compiled as rules, they bind every origin, so a descendant's
 * automated states and the runtime's reads on a child's behalf are held to
 * them.
 */
export function workflowDenials(machine: WorkflowMachine, source: string): GovernanceRule[] {
  return [
    ...compileForbidRules(machine.spec.tools?.forbid_always, { scope: "workflow", source }),
    ...compileForbiddenSkillRules(machine.spec.skills?.forbid_always ?? [], source),
    ...compileForbiddenMountRules(machine.spec.mounts?.forbid_always ?? [], source),
  ];
}

/**
 * An **ancestor's** `skills.forbid_always`, as rules the descendant inherits. A
 * child machine resolves its own enabled set and cannot see a caller's denial,
 * so the denial travels as a rule: any path inside one of those bundles is
 * refused, whatever the child granted itself.
 */
export function compileForbiddenSkillRules(slugs: readonly string[], source: string): GovernanceRule[] {
  if (slugs.length === 0) return [];
  const denied = new Set(slugs);
  return [
    (action, api) => {
      if (action.kind !== "tool-call") return null;
      const skills = api.skills ?? NO_SKILLS;
      if (skills.length === 0) return null;
      let slug: string | null = null;
      const path = pathsOf(action, api).find((p) => {
        slug = skillOfPath(p.path, skills);
        return slug != null && denied.has(slug);
      });
      if (!path || slug == null) return null;
      return {
        decision: "block",
        ruleId: "skill.forbidden",
        reason:
          `[workflow] BLOCKED: ${subject(action, path, api)} belongs to the skill '${slug}', which ` +
          `workflow '${source}' denies in every state it delegates to ` +
          `(skills.forbid_always). A denial beats every grant.`,
        warn: true,
      };
    },
  ];
}

/**
 * Always-permitted run access, independent of the state's `allow` list:
 * `scratchpad/…` — read, write, edit, list (run-isolated, persisted); the
 * context-offload areas — read and list only (writes are blocked above).
 * Evaluated after the safety, policy, and consumer rules (any of which may
 * still block it), just ahead of the per-state defaults — so it loosens only
 * the state `allow` list, never the governed run paths outside it.
 *
 * It opens these areas only to a default file tool the active state is granted
 * — by the workflow-wide grant or its own entry, whatever that entry narrows —
 * and to the host's `essentialTools` (see {@link WorkflowMachine.opensWorkingAreas}).
 * A default tool the state is not granted gets nothing here, so the areas never
 * make a withheld tool callable. Any other tool is left to the state's grant:
 * declaring a host tool's path arguments only ever narrows what it may do, and
 * never makes it callable in a state that does not grant it.
 */
const runOpenAccessRule: GovernanceRule = (action, api) => {
  if (action.kind !== "tool-call") return null;
  const opens = api.machine
    ? api.machine.opensWorkingAreas(action.state, action.tool)
    : DEFAULT_TOOLS.has(action.tool);
  if (!opens) return null;
  const paths = pathsOf(action, api);
  if (paths.length === 0) return null;
  // Open only when every path the call names is: a copy from a mount into the
  // scratchpad is still decided by the state's grant for the tool.
  const zones = paths.map((p) => {
    const zone = classifyWorkspacePath(p.path);
    if (zone === "run-open" && SCRATCHPAD_ACCESSES.has(p.access)) return "open";
    if (zone === "run-offload" && OFFLOAD_ACCESSES.has(p.access)) return "offload";
    return null;
  });
  if (zones.some((zone) => zone === null)) return null;
  return zones.every((zone) => zone === "offload")
    ? { decision: "allow", ruleId: "tool.offload-read" }
    : { decision: "allow", ruleId: "tool.scratchpad" };
};

/**
 * Default rule: the active state's `tools` governance (allow-list matching
 * and the workflow-level `allow_always` grants, via {@link WorkflowMachine.checkAllowed}).
 * Evaluated last, after custom and policy rules, so a custom rule may block a
 * call the state would otherwise permit but cannot loosen the state's grant.
 */
const stateToolsRule: GovernanceRule = (action, { machine, variables }) => {
  if (action.kind !== "tool-call") return null;
  // The runtime's own reads run on runtime authority, so the state's grant does
  // not bind them; every other rule in the pipeline still does.
  if (action.origin === "runtime") return null;
  const { state, tool, args } = action;
  let unresolved: GuardResolutionFailure | undefined;
  const allowed = machine.checkAllowed(state, tool, args, {
    ...(variables ? { variables } : {}),
    onUnresolved: (failure) => {
      unresolved ??= failure;
    },
  });
  if (allowed) return { decision: "allow", ruleId: "tool.allowed" };
  // An unresolvable reference is not a mismatch: the guard itself could not be
  // evaluated, retrying cannot fix that, so the run stops here.
  if (unresolved) return unresolvedGuardVerdict(state, tool, unresolved);
  return notAllowedVerdict(machine, state, tool, args);
};

/** The terminal verdict for a guard whose `${{…}}` reference could not resolve. */
function unresolvedGuardVerdict(
  state: string,
  tool: string,
  failure: GuardResolutionFailure,
): Verdict {
  return {
    decision: "block",
    ruleId: "tool.unresolved-variable",
    terminal: true,
    reason:
      `[workflow] FAILED: '${tool}' in state '${state}' is guarded by ` +
      `'${failure.reference}', which could not be resolved — ${failure.detail}. ` +
      `The run cannot continue against a guard the harness cannot evaluate.`,
    warn: true,
  };
}

/**
 * Safety rule: `archmax_run` executes only scripts that live inside a skill bundle.
 * A code state's script (run by the runtime from the authoring backend) and an
 * agent's scripts (run from a skill bundle) are disjoint by construction: an
 * agent cannot run a code state's script, a file it wrote into the run zone, or
 * another workflow's scripts. Classification uses the resolved skill registry rather than a
 * literal `skills/` string, so an empty registry blocks every `archmax_run`.
 *
 * Non-overridable: evaluated with the safety rules, ahead of `policy`, consumer
 * rules, and the per-state `allow` default, so a broad `tools.allow` entry cannot
 * widen it; a state's entry may still *narrow* execution within the bundles.
 */
const scriptSkillOnlyRule: GovernanceRule = (action, api) => {
  if (action.kind !== "tool-call") return null;
  const path = pathsOf(action, api).find(
    (p) => p.access === "execute" && skillOfPath(p.path, api.skills ?? NO_SKILLS) == null,
  );
  if (!path) return null;
  return {
    decision: "block",
    ruleId: "script.skill-only",
    reason:
      `[workflow] BLOCKED: '${action.tool}' may only execute scripts that live in a skill bundle, ` +
      `and '${path.path}' is not in one. Scripts the agent runs belong in ` +
      `'skills/<capability>/scripts/'; a code state's script lives in its workflow's 'scripts/' ` +
      `and is run by the runtime, never by the agent.`,
    warn: true,
  };
};

/**
 * Safety rule: a declared path argument holds a path or a list of paths. Any
 * other value — a number, an object, a list holding one — is a shape no path
 * rule can read, and a path inside it would pass every rule unseen, so the call
 * is refused before them (`machine/tool-paths.ts`, `malformedPathArgs`).
 */
const pathArgumentRule: GovernanceRule = (action, api) => {
  if (action.kind !== "tool-call") return null;
  const [arg] = malformedPathArgs(action.tool, toolPathsOf(action.tool, api), action.args);
  if (arg === undefined) return null;
  return {
    decision: "block",
    ruleId: "tool.path-argument",
    reason:
      `[workflow] BLOCKED: '${action.tool}' argument '${arg}' must be a path or a list of paths ` +
      `(strings); it holds something else, so the path rules cannot read it.`,
    warn: true,
  };
};

/**
 * Safety rule: a declared path is spelled plainly. A backslash, a control or
 * format character, or whitespace at a segment's edge is refused
 * (`core/workspace.ts`, `pathFormProblem`). The kernel classifies
 * `finance\q3.xlsx` as a run path, while a host that folds `\` to `/` or trims
 * the path would read the `finance` mount, so such a path is refused rather
 * than normalized. The router refuses the same characters.
 */
const pathFormRule: GovernanceRule = (action, api) => {
  if (action.kind !== "tool-call") return null;
  for (const path of pathsOf(action, api)) {
    const problem = pathFormProblem(path.path);
    if (!problem) continue;
    const several = Object.keys(toolPathsOf(action.tool, api) ?? {}).length > 1;
    return {
      decision: "block",
      ruleId: "tool.path-form",
      reason:
        `[workflow] BLOCKED: '${action.tool}' on ${JSON.stringify(path.path)}${several ? ` (${path.arg})` : ""} ` +
        `is not a plain workspace path: ${problem}. Separate segments with '/' and leave no ` +
        `spaces or invisible characters at either end of a name, e.g. '${SESSION_OPEN_DIR}/notes.md'.`,
      warn: true,
    };
  }
  return null;
};

/**
 * Safety rule: the session's own store folder is not addressable by name. The
 * session zone passes a path that starts with the bound session id through
 * unprefixed, so the runtime can address `<session>/checkpoints/` itself. A
 * tool path spelled that way (`s1/checkpoints/x.json`, `s1/./checkpoints/x.json`)
 * would reach the real checkpoint folder while classifying as a run path. Only
 * fires when the caller supplies the session id; the runtime's own writers do
 * not go through the kernel.
 */
const sessionFolderRule: GovernanceRule = (action, api) => {
  if (action.kind !== "tool-call" || !action.sessionId) return null;
  const { sessionId } = action;
  const path = pathsOf(action, api).find((p) => canonicalizeRelPath(p.path).path.split("/")[0] === sessionId);
  if (!path) return null;
  return {
    decision: "block",
    ruleId: "zone.session-folder",
    reason:
      `[workflow] BLOCKED: ${subject(action, path, api)} names this session's own store folder ` +
      `('${sessionId}/'). Workspace paths already start in this session: write ` +
      `'${SESSION_OPEN_DIR}/notes.md' for a file of your own.`,
    warn: true,
  };
};

/**
 * Safety rule: the authoring plane is not addressable. Every
 * {@link AUTHORING_PREFIXES} prefix (`workflows/**`) has no route
 * in the agent's workspace composite, so an agent read finds nothing; a
 * **script** or a **runtime** read naming one is told why, and which prefix. Applies in
 * every state whatever it allows — the plane's isolation is structural, not
 * granted.
 */
const governancePlaneRule: GovernanceRule = (action, api) => {
  if (action.kind !== "tool-call") return null;
  if (action.origin !== "script" && action.origin !== "runtime") return null;
  // A tool that declares no paths is still read by its conventional path
  // argument here: the plane's isolation does not wait on a declaration.
  const declared = pathsOf(action, api).map((p) => p.path);
  const fallback = action.args.file_path ?? action.args.path;
  const targets = declared.length > 0 ? declared : typeof fallback === "string" ? [fallback] : [];
  let prefix: string | null = null;
  const target = targets.find((candidate) => {
    const { path: rel, escapes } = canonicalizeRelPath(candidate);
    prefix = escapes ? null : authoringPlanePrefix(rel);
    return prefix != null;
  });
  if (target == null || prefix == null) return null;
  return {
    decision: "block",
    ruleId: "zone.governance-plane",
    reason:
      `[workflow] BLOCKED: '${action.tool}' on '${target}' addresses the authoring plane ` +
      `('${prefix}/'), which holds ${describeAuthoringPrefix(prefix)}. The ` +
      `harness reads it through the authoring backend; nothing running inside a run can.`,
    warn: true,
  };
};

/**
 * Non-overridable safety rules, evaluated before any policy/consumer rule so
 * none of those can loosen them.
 */
const SAFETY_RULES: readonly GovernanceRule[] = [
  // First: every path rule below reads the declared paths, which this vouches for.
  pathArgumentRule,
  pathFormRule,
  sessionFolderRule,
  governancePlaneRule,
  scriptSkillOnlyRule,
  replyOnlyRule,
  evalBlockRule,
  taskBlockRule,
  readOnlyZoneRule,
  runtimeInternalRule,
  runtimeManagedRule,
  // After the zone rules: a *write* into a bundle is refused as a read-only
  // authored path whether or not the skill is enabled — the more useful reason.
  skillRule,
  // And after the skill rule, for the same reason: a path inside a bundle is
  // named as a skill before it is named as the mount that serves the bundle.
  mountRule,
];

/** Where a denial was declared, which decides its scope, ruleId and wording. */
export type ForbidScope = "workflow" | "state";

/**
 * Compile a `forbid_always` (root) or `forbid` (state) list into governance
 * rules. One implementation for both positions: the entries share the `allow`
 * grammar, so `normalizeAllowEntry` and the argument-guard matcher are the same
 * ones the grant side uses, and the two differ only in what they match and how
 * the refusal reads.
 *
 * A denial is evaluated ahead of every grant and every consumer rule, so **deny
 * beats allow and no narrower level widens a denial**: nothing reaches past a
 * workflow's `forbid_always`, and nothing in a state reaches past its `forbid`.
 * An entry naming the tool `*` denies every tool but `archmax_advance`, which only
 * a guarded entry naming it denies (a bare one is a load error); an entry with
 * argument guards denies only the calls those guards match.
 *
 * Returns an empty list for an empty declaration, so the pipeline is unchanged
 * for a workflow that denies nothing. Pure — the same rules run at runtime and
 * in the validator.
 */
export function compileForbidRules(
  entries: readonly ForbidEntry[] | undefined,
  options: {
    scope: ForbidScope;
    /** The state the entries belong to. Required for `scope: "state"`. */
    state?: string;
    /**
     * The workflow that declared this denial, named in the block reason when it
     * is an **ancestor** of the governed machine — a delegated machine inherits
     * every ancestor's denials, so the refusal must say whose rule stopped it.
     */
    source?: string;
  },
): GovernanceRule[] {
  if (!entries || entries.length === 0) return [];
  const { scope, state, source } = options;
  const from = source ? ` inherited from workflow '${source}'` : "";
  const rules: GovernanceRule[] = [];

  for (const entry of entries) {
    const normalized = normalizeAllowEntry(entry);
    const { tool, argMatchers } = normalized;
    if (!tool) continue; // reported by the schema
    const anyTool = tool === FORBID_ANY_TOOL;
    const key = scope === "workflow" ? "tools.forbid_always" : `states.${state}.tools.forbid`;
    const where = scope === "workflow" ? `the workflow${from}` : `state '${state}'`;
    rules.push((action, api) => {
      if (action.kind !== "tool-call") return null;
      if (!anyTool && action.tool !== tool) return null;
      // No wildcard reaches the advance: movement is the graph's to declare.
      if (anyTool && action.tool === ADVANCE_TOOL) return null;
      if (scope === "state" && action.state !== state) return null;
      // A state's own denial governs that state's surface, which a read on
      // runtime authority runs outside of; only workflow-wide denials bind it.
      if (scope === "state" && action.origin === "runtime") return null;
      // A denial naming a connection denies only the calls through it.
      if (api.machine && !api.machine.connectionMatches(normalized, action.tool, action.args, "deny")) return null;
      const argument = api.machine?.connectionArgument(action.tool);
      const through =
        argument !== undefined && normalized.connection !== undefined ? `${argument}=${normalized.connection}` : null;
      const guards = [through, argMatchers ? describeGuards(normalized) : null].filter(Boolean).join(", ") || null;
      if (argMatchers && !denialMatches(normalized, action, api)) return null;
      const target = describeTargets(action, api);
      return {
        decision: "block",
        ruleId: scope === "workflow" ? "tool.forbidden" : "tool.forbidden-here",
        reason:
          `[workflow] BLOCKED: '${action.tool}'${target} is forbidden by ${where} ` +
          `(${key}${guards ? `: ${guards}` : ""}). A denial beats every grant, so no allow entry ` +
          `here permits it.`,
        warn: true,
      };
    });
  }

  return rules;
}

/**
 * Whether a denial's guards match the call.
 *
 * Resolution is the allow side's own, so a guard binds the same calls whichever
 * list it is written in: `${{…}}` resolves against the run's variables and a
 * dotted name traverses nested arguments. A denial that understood fewer guard
 * forms than the grant beside it would silently match nothing, which is the
 * shape of issue #156. A `paths:` guard matches when **any** path the call names
 * does (the grant side needs every one).
 *
 * The one asymmetry is deliberate. An allow entry whose reference cannot be
 * resolved grants nothing; a forbid entry in the same position must **match**,
 * so an unresolvable guard closes the call rather than opening it.
 */
function denialMatches(entry: NormalizedAllowEntry, action: ToolCallAction, api: RuleApi): boolean {
  const variables = api.variables ?? {};
  if (entry.fromPaths) {
    const values = pathValuesOf(action.tool, toolPathsOf(action.tool, api), action.args);
    return pathGuardMatches(entry, values, "any", variables) ?? true;
  }
  let unresolved = false;
  const kinds = { pathArgs: pathArgNamesOf(action.tool, toolPathsOf(action.tool, api)), side: "deny" } as const;
  const satisfied = argsSatisfy(
    entry.argMatchers,
    action.args,
    variables,
    () => {
      unresolved = true;
    },
    kinds,
  );
  return satisfied || unresolved;
}

/**
 * The paths a denied call named, for the refusal reason: ` on 'x'`, or for a
 * tool declaring several, ` on 'a' (source), 'b' (destination)`. A tool that
 * declares none is named by its `file_path`, as before the path table.
 */
function describeTargets(action: ToolCallAction, api: RuleApi): string {
  const paths = pathsOf(action, api);
  if (paths.length === 0) {
    return typeof action.args.file_path === "string" ? ` on '${action.args.file_path}'` : "";
  }
  return ` on ${paths.map((p) => pathLabel(action, p, api)).join(", ")}`;
}

/**
 * An entry's guards, for the refusal reason: `file_path=logs/**`, or for the
 * `paths:` shorthand — which guards every path argument — `paths=logs/**`.
 */
function describeGuards(entry: NormalizedAllowEntry): string {
  if (entry.fromPaths) return `paths=${(entry.argMatchers?.file_path ?? []).join("|")}`;
  return Object.entries(entry.argMatchers ?? {})
    .map(([name, globs]) => `${name}=${globs.join("|")}`)
    .join(", ");
}

/**
 * Assemble the ordered tool-governance pipeline: safety rules → the workflow's
 * `tools.forbid_always` → the active state's `tools.forbid` → consumer rules →
 * always-permitted run access → per-state defaults. Every declared denial
 * therefore precedes every grant and every consumer rule. The same pipeline runs
 * at runtime and in `validate`.
 */
function toolCallPipeline(
  machine: WorkflowMachine,
  customRules: GovernanceRule[],
  state: string,
): GovernanceRule[] {
  return [
    ...SAFETY_RULES,
    ...compileForbidRules(machine.spec.tools?.forbid_always, { scope: "workflow" }),
    ...compileForbidRules(machine.spec.states[state]?.tools?.forbid, { scope: "state", state }),
    ...customRules,
    runOpenAccessRule,
    stateToolsRule,
  ];
}

/** Fold the tool-call rule pipeline: first non-null verdict wins, else allow. */
function decideToolCall(
  machine: WorkflowMachine,
  action: ToolCallAction,
  customRules: GovernanceRule[],
  mountPrefixes: MountPrefixes,
  variables: VariableStore,
  skills: SkillPrefixes,
): Verdict {
  const api: RuleApi = { machine, mountPrefixes, variables, skills };
  for (const rule of toolCallPipeline(machine, customRules, action.state)) {
    const verdict = rule(action, api);
    if (verdict) return verdict;
  }
  return ALLOW;
}

/**
 * The single governance decision function. Given the machine, a proposed action,
 * and any consumer-supplied governance rules, return a typed verdict. Pure and
 * synchronous, so runtime enforcement and static validation share one path.
 */
export function decide(
  machine: WorkflowMachine,
  action: ProposedAction,
  customRules: GovernanceRule[] = [],
  mountPrefixes: MountPrefixes = NO_MOUNTS,
  variables: VariableStore = {},
  skills: SkillPrefixes = NO_SKILLS,
): Verdict {
  switch (action.kind) {
    case "tool-call":
      return decideToolCall(machine, action, customRules, mountPrefixes, variables, skills);

    case "transition": {
      // The `requires` gate runs before the edge: the state owes a value it can
      // still supply, which is the more useful refusal.
      const unmet = unmetRequirements(machine.requiredVariables(action.from), variables ?? {});
      if (unmet.length > 0) {
        return {
          decision: "block",
          ruleId: "transition.requires",
          reason:
            `cannot leave '${action.from}' yet: ${unmet.map((n) => `'${n}'`).join(", ")} ` +
            `${unmet.length === 1 ? "is" : "are"} not set. Record ` +
            `${unmet.length === 1 ? "it" : "them"} with ${SET_VARIABLES_TOOL}, then advance.`,
        };
      }
      const edge = machine.getTransition(action.from, action.to);
      if (!edge) {
        const valid = machine.transitionTargets(action.from);
        return {
          decision: "block",
          ruleId: "transition.no-edge",
          reason:
            `cannot advance from '${action.from}' to '${action.to}'. ` +
            (valid.length
              ? `Valid target slugs: ${valid.join(", ")}.`
              : "No transitions from this state."),
        };
      }
      return ALLOW;
    }
  }
}
