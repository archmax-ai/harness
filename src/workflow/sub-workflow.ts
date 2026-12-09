/**
 * Sub-workflow dispatch: running another governed machine to completion from
 * inside a session, as its own child session (see `sessions/scope.ts`).
 *
 * Two invariants carry the feature's safety. **Every failure is closed**: a
 * rejected child, a child that raised, an exhausted budget, a refused depth or cycle, an unloadable
 * target, an unresolvable param, and a child that parks with nothing to resume
 * it all raise {@link SubWorkflowError}; nothing returns a half-finished sub-run.
 * **Nothing crosses implicitly**: down, only the arguments the call passed; up,
 * only the closing message, the declared returns, and the runtime's copies of
 * its declared `file` returns. A child's files stay in its own session.
 */

import { Command, GraphInterrupt, isGraphInterrupt } from "@langchain/langgraph";
import type { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import type { Callbacks } from "@langchain/core/callbacks/manager";
import type { RunnableConfig } from "@langchain/core/runnables";
import { AsyncLocalStorageProviderSingleton } from "@langchain/core/singletons";
import { humanNote, lastAgentText } from "../core/messages.js";
import { USAGE_METER_NAME } from "../core/usage-meter.js";
import {
  createWorkflowEventEmitter,
  withEventContext,
  type WorkflowEventHandler,
} from "../core/events.js";
import { DEFAULT_RECURSION_LIMIT } from "../core/deepagents.js";
import {
  parseReferences,
  resolvePath,
  resolveText,
  type VariableReference,
  type VariableStore,
} from "../machine/variables.js";
import { signatureValueIssues, type SignatureEntry, type SignatureValueIssue } from "../machine/signature.js";
import { MANUAL_TRIGGER } from "../machine/triggers.js";
import { GET_VARIABLES_TOOL, workflowToolName } from "../machine/tool-names.js";
import { DEFAULT_SUB_WORKFLOW_CONCURRENCY, DEFAULT_SUB_WORKFLOW_DEPTH } from "../machine/delegation.js";
import { findMock, readMocks } from "../core/tool-mocks.js";
import type { GovernanceRule } from "../kernel/kernel.js";
import type { WorkflowMachine } from "../machine/machine.js";
import { readRaised, readReturns, readWorkflowState, WORKFLOW_STATUSES } from "./state.js";
import {
  fileValueIssues,
  filePathOf,
  hasFileEntries,
  isReturnsRejection,
  missingReturnsNote,
  RETURNS_NOTE_VARIABLE,
  type FileValueCheck,
} from "./signature-checks.js";
import { baseName, type SessionFiles } from "../core/attachments.js";
import {
  childRunConfig,
  childSessionId,
  dispatchIdOf,
  releaseScopes,
  sessionScopeFrom,
  SEED_VARIABLES_KEY,
} from "../sessions/scope.js";

// --- Dispatch -------------------------------------------------------------------

// The default bounds are pure vocabulary (`machine/delegation.ts`); re-exported
// so the dispatcher and what it enforces by default are reached from one module.
export { DEFAULT_SUB_WORKFLOW_CONCURRENCY, DEFAULT_SUB_WORKFLOW_DEPTH };

/** Why a sub-run did not produce a result. Each is a fail-closed outcome. */
export type SubWorkflowFailureKind =
  | "unresolved-param"
  | "missing-param"
  | "invalid-param"
  | "invalid-return"
  | "depth-exceeded"
  | "cycle"
  | "unknown-workflow"
  | "not-delegatable"
  | "disabled"
  | "parked"
  | "rejected"
  /** The child was ended with `archmax_raise` (by its agent, a grader or a code state); the error carries its code and reason. */
  | "raised"
  | "budget"
  | "error";

/**
 * The kinds where nothing ran: a refusal is a governed "no" the caller may
 * correct and retry within the turn (a blocked call); a failure means a child
 * ran and did not finish (a tool error).
 */
export const SUB_WORKFLOW_REFUSAL_KINDS: ReadonlySet<SubWorkflowFailureKind> = new Set([
  "depth-exceeded",
  "cycle",
  "missing-param",
  "invalid-param",
  "unknown-workflow",
  "not-delegatable",
  "disabled",
  "unresolved-param",
] as const);

export function isSubWorkflowRefusal(err: unknown): err is SubWorkflowError {
  return err instanceof SubWorkflowError && SUB_WORKFLOW_REFUSAL_KINDS.has(err.kind);
}

/** A sub-run that did not complete, with its kind and the slug of the machine that failed. */
export class SubWorkflowError extends Error {
  constructor(
    readonly kind: SubWorkflowFailureKind,
    readonly workflow: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "SubWorkflowError";
  }
}

/**
 * What a parked sub-run leaves on its `GraphInterrupt` so the caller can park
 * with it and hand the decision back on resume. Attached rather than replacing
 * the interrupt, which still has to reach whatever suspends on it.
 */
export const SUB_WORKFLOW_PARK = Symbol.for("archmax.subWorkflowPark");

export interface SubWorkflowPark {
  workflow: string;
  /** The sub-run's identity — what its session id derives from. */
  identity: string;
  dispatchId: string;
  /** The child's own pending decision. */
  decision: unknown;
}

function markPark(err: GraphInterrupt, of: Omit<SubWorkflowPark, "decision">): void {
  Object.defineProperty(err, SUB_WORKFLOW_PARK, {
    value: { ...of, decision: err.interrupts[0]?.value } satisfies SubWorkflowPark,
    enumerable: false,
    configurable: true,
  });
}

/** The park a sub-run left on its suspension, if this error carries one. */
export function subWorkflowParkOf(err: unknown): SubWorkflowPark | undefined {
  const park = (err as Record<symbol, unknown> | null)?.[SUB_WORKFLOW_PARK];
  return park as SubWorkflowPark | undefined;
}

/** A composed child runtime: the invocable graph of its governed agent and the machine governing it. */
export interface SubWorkflowRuntime {
  graph: { invoke(input: unknown, config: RunnableConfig): Promise<Record<string, unknown>> };
  machine: WorkflowMachine;
}

/**
 * Who is dispatching: what a child's composition depends on beyond its own
 * slug. Denials accumulate down the chain, so the same target composed under
 * two different callers is two compositions.
 */
export interface DelegationCaller {
  /** Workflow slugs from the outermost session's first delegation down to the caller (empty at the root). */
  chain: readonly string[];
  /**
   * The denials the child inherits: every ancestor's `policy` — the root's and
   * each intermediate caller's — compiled ahead of the child's own rules.
   */
  inheritedPolicyRules: GovernanceRule[];
}

/**
 * A target's call signature, as delegation reads it: its `manual` trigger's
 * typed lists, plus the prose a tool description is built from. `title` and
 * `description` are prose; the lists are enforced.
 */
export interface DelegationSignature {
  requires?: SignatureEntry[];
  returns?: SignatureEntry[];
  title?: string;
  /** The `manual` trigger's `description`: what calling the target does, for its caller. */
  description?: string;
  /** Whether the target declares itself out of service; the dispatch refuses on it. */
  disabled?: boolean;
}

/** Lazily composes and memoizes a child runtime per workflow slug and delegation chain. */
export interface SubWorkflowRegistry {
  resolve(workflow: string, caller?: DelegationCaller): Promise<SubWorkflowRuntime>;
  /** The target's declared signature, for the price of a spec read. */
  signature(workflow: string): Promise<DelegationSignature>;
}

export interface DispatchSubWorkflowInput {
  workflow: string;
  /** Inputs for this dispatch, seeded into the sub-run as locked variables. Strings resolve `${{…}}` against `variables`. */
  params?: Record<string, unknown>;
  /** The dispatching run's variables. */
  variables: VariableStore;
  /** The parent's run config — the session, scope, and dispatch chain come from it. */
  config: RunnableConfig;
  /** The calling state's slug. */
  state: string;
  /** The tool call this dispatch answers. */
  toolCallId?: string;
  /**
   * The dispatch's number in the calling session, when the caller took it: a
   * model's delegation call is numbered in tool-call order from the step's
   * checkpointed count, so a node replayed from its checkpoint numbers it the
   * same. Absent (a script's call), the dispatcher takes the next
   * number free in the session.
   */
  number?: number;
  signal?: AbortSignal;
}

export interface SubWorkflowResult {
  /** The child's closing message. */
  result: string;
  workflow: string;
  /** The state the child finished in. */
  state: string;
  /** The variables the child's `manual` trigger declared in `returns`; absent when it declares none. */
  returns?: Record<string, unknown>;
}

/** The longest rendering of one input value an opening note shows; a longer one is named instead. */
export const OPENING_VALUE_MAX_CHARS = 200;

/** The most an opening note spends on input values in all; an input past it is named instead. */
export const OPENING_VALUES_MAX_CHARS = 1_000;

/**
 * An input value as an opening note shows it: a string JSON-quoted, so a value
 * reads as data and cannot open a line, a list item or a heading of its own; a
 * finite number or a boolean as written. Anything else is not shown.
 */
function renderInputValue(value: unknown): string | undefined {
  if (typeof value === "string") {
    // JSON leaves the two Unicode line terminators bare; escaped, a value stays on its line.
    return JSON.stringify(value).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
  }
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : undefined;
  if (typeof value === "boolean") return String(value);
  return undefined;
}

/**
 * The message a sub-run opens with. A chat request needs a message, and this is
 * the child's whole transcript at that moment, so it stays human-role, marked as
 * an `opening` runtime note.
 *
 * It carries the values of the call's scalar inputs, by name in alphabetical
 * order, so a child does not spend a model call reading what its caller already
 * knew. A value is shown when it renders within {@link OPENING_VALUE_MAX_CHARS}
 * and the note's values stay within {@link OPENING_VALUES_MAX_CHARS}; any other
 * input is named, with the tool that reads it. Only when every input is shown
 * does the note say nothing about reading them.
 */
export function subRunOpening(inputs: Record<string, unknown>): string {
  const shown: string[] = [];
  const named: string[] = [];
  let spent = 0;
  for (const name of Object.keys(inputs).sort()) {
    const rendered = renderInputValue(inputs[name]);
    if (
      rendered === undefined ||
      rendered.length > OPENING_VALUE_MAX_CHARS ||
      spent + rendered.length > OPENING_VALUES_MAX_CHARS
    ) {
      named.push(name);
      continue;
    }
    spent += rendered.length;
    shown.push(`- ${name}: ${rendered}`);
  }
  const begin = "Begin. Your instructions are already in context.";
  const lines = shown.length > 0 ? [`${begin} You were started with these inputs:`, ...shown] : [begin];
  if (named.length > 0) {
    lines.push(
      `${shown.length > 0 ? "Not shown here" : "Your inputs are not shown here"}: ${named.join(", ")}. ` +
        `Read one with ${GET_VARIABLES_TOOL} when you need its value.`,
    );
  }
  return lines.join("\n");
}

export const NO_RESULT_MESSAGE = "(the sub-workflow completed without a closing message)";

export interface SubWorkflowDispatcherOptions {
  registry: SubWorkflowRegistry;
  machine: WorkflowMachine;
  /**
   * The denials a child of this composition inherits: what this composition
   * itself inherited plus its own `policy`, so a grandchild is bound by the root
   * and by every caller between. Absent, the registry falls back to the root's.
   */
  childPolicyRules?: GovernanceRule[];
  /** `maxDepth` bounds nesting, `maxConcurrent` bounds one session's in-flight sub-runs. */
  bounds?: { maxDepth?: number; maxConcurrent?: number };
  onEvent?: WorkflowEventHandler;
  /**
   * The runtime's access to the caller's and the child's files: how a `file`
   * argument is copied into the child and a `file` return copied back. Absent, a
   * target declaring a `file` entry cannot be dispatched (it fails closed).
   */
  files?: SessionFiles;
  /**
   * Why the calling session, in `state`, may not read `path` on runtime authority
   * — the check a `file` argument is held to before anything is copied.
   */
  readDenial?: (state: string, path: string, variables: VariableStore) => string | undefined;
}

export interface SubWorkflowDispatcher {
  dispatch(input: DispatchSubWorkflowInput): Promise<SubWorkflowResult>;
  /** Why this dispatch would be refused (reported as a refused dispatch pair), or `undefined`. */
  refusal(input: DispatchSubWorkflowInput): Promise<SubWorkflowError | undefined>;
  /** Continue a sub-run that stopped for a person, addressed by identity. */
  resume(input: ResumeSubWorkflowInput): Promise<SubWorkflowResult>;
  signature(workflow: string): Promise<DelegationSignature>;
  /**
   * Take the sub-runs completed in this session since the last drain. A ledger,
   * because a script's dispatch reaches the PTC gateway, which cannot write graph state.
   */
  drainDispatches(sessionId: string): SubWorkflowDispatchRecord[];
  /**
   * Take every dispatch number up to `upTo` in `sessionId` as used: the count
   * the session's checkpointed state holds, plus the delegation calls of the
   * tool batch in progress, which are numbered in tool-call order. A dispatch
   * made without a number (a script's) takes the next one above.
   */
  reserve(sessionId: string, upTo: number): void;
  /** The highest dispatch number taken or reserved in `sessionId`; `0` when none. */
  dispatchCount(sessionId: string): number;
  /** Release a session's ledger, and every sub-run scope beneath it. */
  release(sessionId: string): void;
}

export interface SubWorkflowDispatchRecord {
  workflow: string;
  status: "ok" | "error";
  reason?: string;
}

export interface ResumeSubWorkflowInput {
  workflow: string;
  identity: string;
  dispatchId: string;
  config: RunnableConfig;
  /** What the person decided, handed to the child's suspended `interrupt()`. */
  resume: unknown;
  /** The calling state, for events. */
  state: string;
}

/** A counting semaphore: excess dispatches queue rather than fail. */
function createSemaphore(limit: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
    while (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    active += 1;
    try {
      return await fn();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}

/**
 * The handlers a run attaches for itself, which a child's own run attaches
 * again: LangGraph's for its `messages` and `tools` stream modes, each writing
 * into the stream of the run that attached it, and the runtime's usage meter.
 */
const OWN_RUN_HANDLER_NAMES: ReadonlySet<string> = new Set([
  "StreamMessagesHandler",
  "StreamProtocolMessagesHandler",
  "StreamToolsHandler",
  USAGE_METER_NAME,
]);

const isOwnRunHandler = (handler: unknown): boolean =>
  OWN_RUN_HANDLER_NAMES.has(String((handler as { name?: unknown } | null)?.name ?? ""));

/**
 * The callbacks a child is invoked with: everything its caller's run hands down,
 * minus the handlers the caller's run attached for itself, or `undefined` when
 * the caller hands nothing down.
 *
 * A child runs inside its caller's tool call, so it inherits the caller's
 * callbacks through LangChain's ambient config, the handler of the caller's
 * own stream among them. That handler would report every token the child's
 * model produces as the caller's text, with the caller's state and no dispatch,
 * and the caller's meter would read the child's calls a second time. The
 * child's own turn runner streams the child's text, tagged with the dispatch,
 * and meters the child's calls. A host's tracer and the run tree are kept.
 */
function callbacksForChild(): Callbacks | undefined {
  const inherited = (AsyncLocalStorageProviderSingleton.getRunnableConfig() as RunnableConfig | undefined)
    ?.callbacks;
  if (inherited === undefined) return undefined;
  if (Array.isArray(inherited)) return inherited.filter((handler) => !isOwnRunHandler(handler));
  const manager = inherited.copy();
  for (const handler of [...manager.handlers, ...manager.inheritableHandlers]) {
    if (isOwnRunHandler(handler)) manager.removeHandler(handler as BaseCallbackHandler);
  }
  return manager;
}

export function createSubWorkflowDispatcher(
  opts: SubWorkflowDispatcherOptions,
): SubWorkflowDispatcher {
  const emit = createWorkflowEventEmitter(opts.onEvent);
  const maxDepth = opts.bounds?.maxDepth ?? DEFAULT_SUB_WORKFLOW_DEPTH;
  const maxConcurrent = opts.bounds?.maxConcurrent ?? DEFAULT_SUB_WORKFLOW_CONCURRENCY;
  const withSlot = createSemaphore(maxConcurrent);

  /**
   * The highest dispatch number taken in each session. A floor, never the
   * count itself: the count is the session's checkpointed `dispatchCount`,
   * which governance reserves here before anything can dispatch, so a fresh
   * agent — one per turn, on any worker — continues where the session left off.
   */
  const taken = new Map<string, number>();
  const reserve = (sessionId: string, upTo: number) => {
    if (upTo > (taken.get(sessionId) ?? 0)) taken.set(sessionId, upTo);
  };
  /** The dispatch's number: the one its caller took, else the next free one. */
  const numberFor = (sessionId: string, number: number | undefined): number => {
    const n = number ?? (taken.get(sessionId) ?? 0) + 1;
    reserve(sessionId, n);
    return n;
  };
  /** A dispatch's names: its number, the child's session id, and its dispatch id. */
  const nameDispatch = (input: DispatchSubWorkflowInput) => {
    const callerId = sessionScopeFrom(input.config).sessionId;
    const identity = String(numberFor(callerId, input.number));
    return { identity, dispatchId: dispatchIdOf(childSessionId(callerId, identity)) };
  };

  /** Sub-runs completed per session, awaiting a drain into the trail. */
  const dispatched = new Map<string, SubWorkflowDispatchRecord[]>();
  const record = (config: RunnableConfig, entry: SubWorkflowDispatchRecord) => {
    const key = sessionScopeFrom(config).sessionId;
    const ledger = dispatched.get(key);
    if (ledger) ledger.push(entry);
    else dispatched.set(key, [entry]);
  };

  const failed = (workflow: string, finishedIn: string, rejected: string) =>
    new SubWorkflowError(
      "rejected",
      workflow,
      `Sub-workflow '${workflow}' was rejected in state '${finishedIn}': ${rejected}`,
    );

  /** The file check a `file` argument is held to: a file the caller holds and may read on runtime authority. */
  function callerFiles(input: DispatchSubWorkflowInput): FileValueCheck {
    const callerId = sessionScopeFrom(input.config).sessionId;
    return {
      kind: (path) => (opts.files ? opts.files.kind(callerId, path) : Promise.resolve("missing")),
      size: (path) => (opts.files ? opts.files.size(callerId, path) : Promise.resolve(undefined)),
      denied: (path) => opts.readDenial?.(input.state, path, input.variables),
    };
  }

  /** The port, or the closed failure of a dispatch that would have to copy a file without one. */
  function filesFor(workflow: string): SessionFiles {
    if (opts.files) return opts.files;
    throw new SubWorkflowError(
      "error",
      workflow,
      `Sub-workflow '${workflow}' declares a 'file' entry, but this assembly cannot copy files between sessions.`,
    );
  }

  /**
   * Copy each `file` argument into the child's `scratchpad/attachments/`, in
   * declaration order, and return the seeds with the child-side paths. The
   * child gets its own copy: nothing it does reaches the caller's file.
   */
  async function copyFilesIn(
    workflow: string,
    requires: SignatureEntry[],
    params: Record<string, unknown>,
    callerId: string,
    childId: string,
  ): Promise<Record<string, unknown>> {
    if (!hasFileEntries(requires)) return params;
    const files = filesFor(workflow);
    const seeds = { ...params };
    for (const entry of requires) {
      const value = params[entry.name];
      if (entry.type !== "file" || typeof value !== "string") continue;
      const path = filePathOf(value);
      const read = await files.read(callerId, path);
      const placed = "error" in read ? read : await files.place(childId, baseName(path), read.bytes);
      if ("error" in placed) {
        throw new SubWorkflowError(
          "invalid-param",
          workflow,
          `Refusing to run sub-workflow '${workflow}': its argument '${entry.name}' could not be copied ` +
            `into the sub-workflow: ${placed.error}`,
        );
      }
      seeds[entry.name] = placed.path;
    }
    return seeds;
  }

  /** Everything that can refuse a dispatch, before anything is composed. Shared by `dispatch` and `refusal`. */
  async function check(input: DispatchSubWorkflowInput): Promise<{
    params: Record<string, unknown>;
    signature: DelegationSignature;
    mock?: { result?: unknown };
  }> {
    const { workflow } = input;
    const scope = sessionScopeFrom(input.config);
    const depth = scope.depth + 1;
    const chain = [...scope.chain, workflow].join(" → ");

    if (depth > maxDepth) {
      throw new SubWorkflowError(
        "depth-exceeded",
        workflow,
        `Refusing to run sub-workflow '${workflow}': it would be ${depth} delegations deep, ` +
          `past the dispatcher's limit of ${maxDepth}. Chain so far: ${chain}.`,
      );
    }
    if (scope.chain.includes(workflow)) {
      throw new SubWorkflowError(
        "cycle",
        workflow,
        `Refusing to run sub-workflow '${workflow}': it is already running in this chain ` +
          `(${chain}), so the run would not terminate.`,
      );
    }

    const params = resolveParams(input.params, input.variables, workflow);

    // A declared mock stands in for the whole sub-run and is served here, so a
    // mocked dispatch is indistinguishable from a real one except that no child runs.
    const mock = findMock(readMocks(input.config.configurable), workflowToolName(workflow), params);
    const signature = await opts.registry.signature(workflow).catch((err: unknown) => {
      if (mock) return {} as DelegationSignature;
      throw err;
    });

    if (signature.disabled) {
      throw new SubWorkflowError(
        "disabled",
        workflow,
        `Refusing to run sub-workflow '${workflow}': it is disabled ` +
          `('disabled: true' in its workflow.yaml), so it starts no run. Remove that ` +
          `flag to re-enable it.`,
      );
    }

    const requires = signature.requires ?? [];
    const missing = requires.map((entry) => entry.name).filter((name) => !Object.hasOwn(params, name));
    if (missing.length > 0) {
      throw new SubWorkflowError(
        "missing-param",
        workflow,
        `Refusing to run sub-workflow '${workflow}': it requires ` +
          `${missing.map((n) => `'${n}'`).join(", ")}, which this call does not supply. ` +
          `Call it again with ${missing.length === 1 ? "that argument" : "those arguments"}.`,
      );
    }
    const invalid = invalidOf(signatureValueIssues(requires, params));
    if (invalid.length > 0) {
      const ruled = invalid.some((issue) => issue.rule);
      throw new SubWorkflowError(
        "invalid-param",
        workflow,
        `Refusing to run sub-workflow '${workflow}': ${invalid.map((issue) => issue.message).join("; ")}. ` +
          `Call it again with ${invalid.length === 1 ? "a value" : "values"} of the declared type` +
          `${ruled ? ", meeting its rules" : ""}.`,
      );
    }
    // A `file` argument must name a file the caller holds and may read: it is
    // copied into the child before the child runs, so a miss is refused here.
    if (hasFileEntries(requires)) {
      const missingFiles = await fileValueIssues(requires, params, callerFiles(input));
      if (missingFiles.length > 0) {
        throw new SubWorkflowError(
          "invalid-param",
          workflow,
          `Refusing to run sub-workflow '${workflow}': ${missingFiles.map((issue) => issue.message).join("; ")}. ` +
            `Call it again with ${missingFiles.length === 1 ? "a path" : "paths"} naming a file this session may read.`,
        );
      }
    }
    return { params, signature, ...(mock ? { mock } : {}) };
  }

  async function refusal(input: DispatchSubWorkflowInput): Promise<SubWorkflowError | undefined> {
    try {
      await check(input);
      return undefined;
    } catch (err) {
      if (!isSubWorkflowRefusal(err)) return undefined;
      reportRefusal(input, err);
      return err;
    }
  }

  /** Bracket a dispatch that never ran, so an attempted delegation that was stopped is visible. */
  function reportRefusal(input: DispatchSubWorkflowInput, err: SubWorkflowError): void {
    const scope = sessionScopeFrom(input.config);
    const { dispatchId } = nameDispatch(input);
    const common = {
      state: input.state,
      workflow: input.workflow,
      dispatchId,
      ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
    };
    emit({
      type: "sub-workflow-start",
      ...common,
      depth: scope.depth + 1,
      ...(scope.chain.length ? { chain: [...scope.chain] } : {}),
    });
    emit({ type: "sub-workflow-result", ...common, status: "error", durationMs: 0, reason: err.message });
  }

  async function dispatch(input: DispatchSubWorkflowInput): Promise<SubWorkflowResult> {
    const { workflow, state } = input;
    const scope = sessionScopeFrom(input.config);
    const { identity, dispatchId } = nameDispatch(input);

    emit({
      type: "sub-workflow-start",
      state,
      workflow,
      dispatchId,
      depth: scope.depth + 1,
      ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
      ...(scope.chain.length ? { chain: [...scope.chain] } : {}),
    });
    const startedAt = Date.now();
    // Return names only: this stream is a diagnostic channel, not a data one.
    const settle = (
      status: "ok" | "error" | "parked",
      reason?: string,
      returns?: Record<string, unknown>,
    ) =>
      emit({
        type: "sub-workflow-result",
        state,
        workflow,
        dispatchId,
        ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
        status,
        durationMs: Date.now() - startedAt,
        ...(reason ? { reason } : {}),
        ...(returns ? { returns: Object.keys(returns) } : {}),
      });

    try {
      const { params, signature, mock } = await check(input);
      if (mock) {
        // A mock has no child session: its `file` returns name the caller's own
        // files (a case seeds them), copied by the same rule a real return is.
        const mocked = await applyMock(mock, workflow, signature.returns, (declared, handed) =>
          copyFilesBack(workflow, declared, handed, scope.sessionId, scope.sessionId),
        );
        settle("ok", undefined, mocked.returns);
        record(input.config, { workflow, status: "ok" });
        return mocked;
      }
      const result = await withSlot(() =>
        run({
          ...input,
          dispatchId,
          identity,
          params,
          requires: signature.requires ?? [],
          returns: signature.returns ?? [],
        }),
      );
      settle("ok", undefined, result.returns);
      record(input.config, { workflow, status: "ok" });
      return result;
    } catch (err) {
      // A child parking surfaces as a `GraphInterrupt`: not a failure, marked so
      // the caller can park with the child, and rethrown untouched.
      if (isGraphInterrupt(err)) {
        settle("parked");
        markPark(err, { workflow, identity, dispatchId });
        throw err;
      }
      const failure =
        err instanceof SubWorkflowError
          ? err
          : new SubWorkflowError(
              (err as Error)?.name === "AbortError" ? "budget" : "error",
              workflow,
              `Sub-workflow '${workflow}' failed: ${(err as Error)?.message ?? String(err)}`,
              { cause: err },
            );
      settle("error", failure.message);
      record(input.config, { workflow, status: "error", reason: failure.message });
      throw failure;
    }
  }

  /** This composition as the caller of a dispatch made under `config`. */
  function caller(config: RunnableConfig): DelegationCaller | undefined {
    if (!opts.childPolicyRules) return undefined;
    return { chain: sessionScopeFrom(config).chain, inheritedPolicyRules: opts.childPolicyRules };
  }

  /**
   * The config a child is invoked with: its own session, the dispatch chain, a
   * whole-turn bound, and its caller's callbacks without the caller's streams
   * (see {@link callbacksForChild}).
   */
  function childConfig(
    parent: RunnableConfig,
    child: { identity: string; workflow: string; dispatchId: string },
  ): RunnableConfig {
    const callbacks = callbacksForChild();
    return {
      recursionLimit: DEFAULT_RECURSION_LIMIT,
      ...childRunConfig(parent, child),
      ...(callbacks !== undefined ? { callbacks } : {}),
    };
  }

  async function run(
    input: DispatchSubWorkflowInput & {
      dispatchId: string;
      identity: string;
      params: Record<string, unknown>;
      requires: SignatureEntry[];
      returns: SignatureEntry[];
    },
  ): Promise<SubWorkflowResult> {
    const { workflow } = input;
    const child = await opts.registry.resolve(workflow, caller(input.config));
    const config = childConfig(input.config, {
      identity: input.identity,
      workflow,
      dispatchId: input.dispatchId,
    });
    const sessions = {
      callerId: sessionScopeFrom(input.config).sessionId,
      childId: sessionScopeFrom(config).sessionId,
    };
    // Exactly what the caller declared — a `file` argument as the child's own
    // copy — seeded as its host would, locked.
    const seeds = await copyFilesIn(workflow, input.requires, input.params, sessions.callerId, sessions.childId);
    const configurable = { ...(config.configurable ?? {}), [SEED_VARIABLES_KEY]: seeds };

    // Everything the child emits is tagged with this dispatch.
    const state = await withEventContext({ subWorkflowDispatchId: input.dispatchId }, () =>
      child.graph.invoke(
        { messages: [humanNote("opening", subRunOpening(seeds))] },
        { ...config, configurable, ...(input.signal ? { signal: input.signal } : {}) },
      ),
    );

    const fields = readWorkflowState(state);
    const finishedIn = fields.workflowState ?? child.machine.entry;
    // A park normally leaves through the `GraphInterrupt` above; settling in an
    // awaiting status means nothing would ever resume the child, so it fails closed.
    if (
      fields.status === WORKFLOW_STATUSES.awaitingInput ||
      fields.status === WORKFLOW_STATUSES.awaitingDecision
    ) {
      throw new SubWorkflowError(
        "parked",
        workflow,
        `Sub-workflow '${workflow}' settled in state '${finishedIn}' with status ` +
          `'${fields.status}' but no pending suspension, so nothing could resume it.`,
      );
    }
    const returns = await settledReturns(workflow, state, finishedIn, input.returns, sessions);
    return { result: closingMessage(state), workflow, state: finishedIn, ...(returns ? { returns } : {}) };
  }

  /**
   * The declared returns of a child that settled, held to the target's typed
   * signature. A child that left some unset completed anyway: its caller gets
   * every declared one, the unset ones empty (`null`), and a `note` naming
   * them. A value that does not conform
   * fails the call `invalid-return` — the reason its own completion check
   * rejected it; any other rejection stays `rejected`. A child that raised owes
   * no returns: it fails as `raised`, carrying its agent's code and reason. A
   * `file` return is copied into the caller's `scratchpad/attachments/` under a
   * name nothing there holds, and handed on as that path.
   */
  async function settledReturns(
    workflow: string,
    state: Record<string, unknown>,
    finishedIn: string,
    declared: SignatureEntry[],
    sessions: { callerId: string; childId: string },
  ): Promise<Record<string, unknown> | undefined> {
    const fields = readWorkflowState(state);
    if (fields.status === WORKFLOW_STATUSES.failed) {
      const raised = readRaised(state);
      throw new SubWorkflowError(
        "raised",
        workflow,
        `Sub-workflow '${workflow}' failed: its agent raised '${raised?.code ?? "unknown"}' in state ` +
          `'${raised?.state ?? finishedIn}': ${raised?.reason ?? "no reason recorded"}`,
      );
    }
    if (fields.rejected && !isReturnsRejection(fields.rejected)) throw failed(workflow, finishedIn, fields.rejected);
    const returns = readReturns(state, declared.map((entry) => entry.name));
    const issues = signatureValueIssues(declared, returns ?? {});
    if (invalidOf(issues).length > 0) throw returnsFailure(workflow, `in state '${finishedIn}'`, issues);
    // Rejected for its returns, though their shapes conform: a `file` return
    // naming no file it may hand on. Failed closed as the returns failure it is.
    if (fields.rejected) {
      throw new SubWorkflowError(
        "invalid-return",
        workflow,
        `Sub-workflow '${workflow}' settled in state '${finishedIn}' with returns it could not hand back: ` +
          fields.rejected,
      );
    }
    const handed = withMissingNote(returns, issues);
    return handed && hasFileEntries(declared)
      ? copyFilesBack(workflow, declared, handed, sessions.childId, sessions.callerId)
      : handed;
  }

  /**
   * Copy each `file` return from the session that holds it into the caller's
   * `scratchpad/attachments/`, under a name nothing there holds — an earlier or
   * concurrent call's copy included — and hand the caller that path instead.
   */
  async function copyFilesBack(
    workflow: string,
    declared: SignatureEntry[],
    returns: Record<string, unknown>,
    fromId: string,
    callerId: string,
  ): Promise<Record<string, unknown>> {
    const files = filesFor(workflow);
    const handed = { ...returns };
    for (const entry of declared) {
      const value = returns[entry.name];
      if (entry.type !== "file" || typeof value !== "string") continue;
      const path = filePathOf(value);
      const read = await files.read(fromId, path);
      const placed = "error" in read ? read : await files.place(callerId, baseName(path), read.bytes);
      if ("error" in placed) {
        throw new SubWorkflowError(
          "invalid-return",
          workflow,
          `Sub-workflow '${workflow}' returned '${entry.name}' as '${path}', which could not be copied back: ` +
            placed.error,
        );
      }
      handed[entry.name] = placed.path;
    }
    return handed;
  }

  /** Continue a child that stopped for a person: the same invoke, entered with a `Command({ resume })`. */
  async function resume(input: ResumeSubWorkflowInput): Promise<SubWorkflowResult> {
    const { workflow, state: callingState } = input;
    const startedAt = Date.now();
    const child = await opts.registry.resolve(workflow, caller(input.config));
    const config = childConfig(input.config, {
      identity: input.identity,
      workflow,
      dispatchId: input.dispatchId,
    });
    const settle = (outcome: { status: "ok"; returns?: Record<string, unknown> } | { status: "error"; reason: string }) =>
      emit({
        type: "sub-workflow-result",
        state: callingState,
        workflow,
        dispatchId: input.dispatchId,
        status: outcome.status,
        durationMs: Date.now() - startedAt,
        ...(outcome.status === "error" ? { reason: outcome.reason } : {}),
        ...(outcome.status === "ok" && outcome.returns ? { returns: Object.keys(outcome.returns) } : {}),
      });

    try {
      const state = await withEventContext({ subWorkflowDispatchId: input.dispatchId }, () =>
        child.graph.invoke(new Command({ resume: input.resume }), config),
      );
      const fields = readWorkflowState(state);
      const finishedIn = fields.workflowState ?? child.machine.entry;
      const declared = (await opts.registry.signature(workflow)).returns ?? [];
      const returns = await settledReturns(workflow, state, finishedIn, declared, {
        callerId: sessionScopeFrom(input.config).sessionId,
        childId: sessionScopeFrom(config).sessionId,
      });
      settle({ status: "ok", returns });
      return { result: closingMessage(state), workflow, state: finishedIn, ...(returns ? { returns } : {}) };
    } catch (err) {
      if (isGraphInterrupt(err)) {
        markPark(err, { workflow, identity: input.identity, dispatchId: input.dispatchId });
        throw err;
      }
      const failure =
        err instanceof SubWorkflowError
          ? err
          : new SubWorkflowError(
              "error",
              workflow,
              `Sub-workflow '${workflow}' failed after resuming: ` +
                `${(err as Error)?.message ?? String(err)}`,
              { cause: err },
            );
      settle({ status: "error", reason: failure.message });
      throw failure;
    }
  }

  return {
    dispatch,
    refusal,
    resume,
    signature: (w) => opts.registry.signature(w),
    drainDispatches(sessionId) {
      const ledger = dispatched.get(sessionId) ?? [];
      dispatched.delete(sessionId);
      return ledger;
    },
    reserve,
    dispatchCount: (sessionId) => taken.get(sessionId) ?? 0,
    release(sessionId) {
      releaseScopes(dispatched, sessionId);
      dispatched.delete(sessionId);
      releaseScopes(taken, sessionId);
    },
  };
}

/** Turn a matched mock into the dispatch's result, held to the target's declared contract like a real sub-run. */
async function applyMock(
  mock: { result?: unknown },
  workflow: string,
  returns: SignatureEntry[] | undefined,
  copyBack: (declared: SignatureEntry[], handed: Record<string, unknown>) => Promise<Record<string, unknown>>,
): Promise<SubWorkflowResult> {
  const declared = mock.result;
  if (declared != null && typeof declared === "object" && "error" in declared) {
    throw new SubWorkflowError(
      "rejected",
      workflow,
      `Sub-workflow '${workflow}' failed (mocked): ${String((declared as { error: unknown }).error)}`,
    );
  }
  const asObject =
    declared != null && typeof declared === "object" ? (declared as Record<string, unknown>) : undefined;
  const result =
    typeof asObject?.message === "string"
      ? asObject.message
      : typeof declared === "string"
        ? declared
        : JSON.stringify(declared ?? null);
  const state = typeof asObject?.state === "string" ? asObject.state : "(mocked)";

  const wanted = returns ?? [];
  if (wanted.length === 0) return { result, workflow, state };

  // A mock stands in for the sub-run, so it is held to what a real one hands
  // back: a mistyped value fails, and an unset one is handed on empty and named in the note.
  const supplied = (asObject?.returns ?? {}) as Record<string, unknown>;
  const issues = signatureValueIssues(wanted, supplied);
  if (invalidOf(issues).length > 0) throw returnsFailure(workflow, "(mocked)", issues);
  const set = withMissingNote(
    Object.fromEntries(wanted.map((entry) => [entry.name, supplied[entry.name]])),
    issues,
  );
  const handed = set && hasFileEntries(wanted) ? await copyBack(wanted, set) : set;
  return { result, workflow, state, ...(handed ? { returns: handed } : {}) };
}

/**
 * The returns a caller gets: every declared one, in declaration order — one the
 * child left unset handed on empty, as `null` (never dropped, never
 * `undefined`) — and, when it left any unset, a `note` naming them.
 */
function withMissingNote(
  returns: Record<string, unknown> | undefined,
  issues: SignatureValueIssue[],
): Record<string, unknown> | undefined {
  if (!returns) return undefined;
  const unset = issues.filter((issue) => issue.kind === "missing").map((issue) => issue.name);
  if (unset.length === 0) return returns;
  const handed = Object.fromEntries(
    Object.entries(returns).map(([name, value]) => [name, unset.includes(name) ? null : value]),
  );
  return { ...handed, [RETURNS_NOTE_VARIABLE]: missingReturnsNote(unset) };
}

/** The invalid-value issues of a signature check, in declaration order. */
function invalidOf(issues: SignatureValueIssue[]): Extract<SignatureValueIssue, { kind: "invalid" }>[] {
  return issues.filter((issue): issue is Extract<SignatureValueIssue, { kind: "invalid" }> => issue.kind === "invalid");
}

/**
 * A child whose declared returns do not conform to its signature's types: the
 * call fails `invalid-return`, and no partial result reaches the caller.
 */
function returnsFailure(workflow: string, where: string, issues: SignatureValueIssue[]): SubWorkflowError {
  return new SubWorkflowError(
    "invalid-return",
    workflow,
    `Sub-workflow '${workflow}' settled ${where} with returns its '${MANUAL_TRIGGER}' trigger ` +
      `types otherwise: ${invalidOf(issues).map((issue) => issue.message).join("; ")}.`,
  );
}

/**
 * Resolve a dispatch's params against the dispatching run's variables: strings
 * are substituted, everything else passes through. A string that is exactly one
 * reference takes the referenced value itself, so a number stays a number; a
 * string mixing text and references is substituted as text. Fails closed on an
 * unresolved reference: a literal `${{…}}` must never become a sub-run's fact.
 */
export function resolveParams(
  params: Record<string, unknown> | undefined,
  variables: VariableStore,
  workflow: string,
): Record<string, unknown> {
  if (!params) return {};
  const resolved: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(params)) {
    if (typeof value !== "string") {
      resolved[name] = value;
      continue;
    }
    const substituted = resolveText(value, variables);
    const whole = wholeReference(value);
    if (substituted.ok && whole) {
      // Resolution already proved the reference set and scalar; seed the value, not its rendering.
      resolved[name] = resolvePath(variables[whole.name]!.value, whole.path);
      continue;
    }
    if (!substituted.ok) {
      throw new SubWorkflowError(
        "unresolved-param",
        workflow,
        `Cannot run sub-workflow '${workflow}': its param '${name}' references ` +
          `${substituted.detail}.`,
      );
    }
    resolved[name] = substituted.pattern;
  }
  return resolved;
}

/** The one reference an argument consists of, when it is exactly one reference and nothing else. */
function wholeReference(value: string): VariableReference | undefined {
  const refs = parseReferences(value);
  return refs.length === 1 && refs[0]!.index === 0 && refs[0]!.raw === value ? refs[0] : undefined;
}

/** The child's closing message: its last assistant text, or an explicit note when it said nothing. */
export function closingMessage(state: unknown): string {
  return lastAgentText((state as { messages?: unknown[] })?.messages ?? []) || NO_RESULT_MESSAGE;
}
