/**
 * The control tools: `archmax_advance`, `archmax_wait`, `archmax_reset`,
 * `archmax_raise`, `archmax_get_variables`, `archmax_set_variables` — and
 * `archmax_get_history`, which only a grader state is offered.
 *
 * Each is a declaration whose body never runs in a wired assembly: governance
 * intercepts the session's agent's call in `wrapToolCall`, where checkpointed
 * state is in hand, and services it with the handler here. A handler returns the
 * tool message the model reads and, when the call changed the run, the `Command`
 * committing it. An automated state's controls (`automated-controls.ts`) reuse
 * the same schemas, handlers and {@link transitionUpdate}.
 */
import { ToolMessage } from "@langchain/core/messages";
import type { StructuredTool } from "@langchain/core/tools";
import { Command } from "@langchain/langgraph";
import { tool } from "langchain";
import { z } from "zod";
import { spokeSinceLastHumanMessage } from "../core/messages.js";
import { canonicalizeRelPath } from "../core/workspace.js";
import {
  classifyWorkspacePath,
  mountNameOf,
  NO_MOUNTS,
  type MountPrefixes,
  type WorkspaceZone,
} from "../core/zones.js";
import { decide } from "../kernel/kernel.js";
import type { WorkflowMachine } from "../machine/machine.js";
import { signatureValueIssues } from "../machine/signature.js";
import { isWaitDurationShaped, parseWaitDuration, WAIT_DURATION_FORM } from "../machine/wait-duration.js";
import {
  ADVANCE_TOOL,
  GET_VARIABLES_TOOL,
  RAISE_TOOL,
  RESET_TOOL,
  SET_VARIABLES_TOOL,
  WAIT_TOOL,
} from "../machine/tool-names.js";
import {
  isRootPathValue,
  normalizeTitle,
  pathGuardVariables,
  resolvePath,
  TITLE_VARIABLE,
  titleWriteError,
  VARIABLE_NAME_PATTERN,
  type UnresolvedGlob,
  type VariableStore,
} from "../machine/variables.js";
import { decisionRecordFor, inputRecordFor } from "./parks.js";
import { fileValueIssues, type FileValueCheck } from "./signature-checks.js";
import {
  currentWorkflowState,
  NO_PENDING_FAILURE,
  readVariables,
  readWorkflowState,
  WORKFLOW_STATUSES,
  type MoveKind,
  type PendingDecision,
  type PendingInput,
  type RaiseRecord,
  type TrailStep,
  type WorkflowStateFields,
  type WorkflowUpdate,
} from "./state.js";

export { ADVANCE_TOOL, GET_VARIABLES_TOOL, RAISE_TOOL, RESET_TOOL, SET_VARIABLES_TOOL, WAIT_TOOL };

// --- Replies ------------------------------------------------------------------

function toolReply(name: string, toolCallId: string, content: string): ToolMessage {
  return new ToolMessage({ content, tool_call_id: toolCallId, name });
}

/** The one refusal shape: an error-status tool message, so the model self-corrects and a view classifies it. */
export function refusal(name: string, toolCallId: string, text: string): ToolMessage {
  return new ToolMessage({ content: text, tool_call_id: toolCallId, name, status: "error" });
}

function commit(update: WorkflowUpdate): Command {
  return new Command({ update });
}

/** A control tool's declaration: a body that only says it is unwired. */
function declaration(name: string, description: string, schema: z.ZodTypeAny): StructuredTool {
  return tool(async () => `${name} is unavailable: the workflow middleware is not installed.`, {
    name,
    description,
    schema,
  }) as unknown as StructuredTool;
}

function schemaIssues(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".") || "(input)"}: ${i.message}`).join("; ");
}

// --- Evidence -----------------------------------------------------------------

/** Most paths one advance may attach — a bound on what a person is asked to read. */
export const MAX_ADVANCE_EVIDENCE = 20;

/** Zones an attached path may address: everything the agent itself can read. */
const READABLE_ZONES: ReadonlySet<WorkspaceZone> = new Set<WorkspaceZone>([
  "run-open",
  "run",
  "authored",
  "run-offload",
]);

export type EvidenceValidation = { ok: true; paths: string[] } | { ok: false; reason: string };

/**
 * Validate attached evidence paths (canonical, deduplicated) or give the reason
 * the call is refused. Classified through the kernel's classifier and mount
 * table, so what may be attached cannot drift from what the agent can read.
 */
export function validateAdvanceEvidence(
  paths: readonly string[],
  mounts: MountPrefixes = NO_MOUNTS,
): EvidenceValidation {
  if (paths.length > MAX_ADVANCE_EVIDENCE) {
    return {
      ok: false,
      reason:
        `${paths.length} evidence paths were attached; at most ${MAX_ADVANCE_EVIDENCE} may be. ` +
        `Attach the artifacts the decision actually rests on.`,
    };
  }
  const out: string[] = [];
  for (const entry of paths) {
    const raw = String(entry).trim();
    const { path: rel } = canonicalizeRelPath(raw);
    const zone = classifyWorkspacePath(raw, mounts);
    if (zone === "escapes") {
      return { ok: false, reason: `evidence path '${raw}' points outside the workspace.` };
    }
    if (zone === "root" || rel === "") {
      return { ok: false, reason: `an evidence path is empty — name a file, not the workspace root.` };
    }
    if (!READABLE_ZONES.has(zone)) {
      return {
        ok: false,
        reason:
          `evidence path '${raw}' addresses a runtime-internal area, which is not readable — ` +
          `attach what you wrote under 'scratchpad/'.`,
      };
    }
    if (!out.includes(rel)) out.push(rel);
  }
  return { ok: true, paths: out };
}

// --- Schemas and declarations ---------------------------------------------------

export const advanceSchema = z.object({
  to: z.string().describe("Target state slug, as declared in the current state's transitions."),
  reason: z.string().min(1).describe("One sentence: why advance now."),
  evidence: z
    .array(z.string())
    .optional()
    .describe(
      "Files for the person deciding, when `to` is a human state: workspace-relative paths " +
        "(e.g. ['scratchpad/refund.json']), shown with that state's own. Refused on any other target.",
    ),
});

export const waitSchema = z.object({
  reason: z.string().min(1).describe("One sentence: what the run is waiting for."),
  until: z
    .string()
    .optional()
    .describe(
      "When to be resumed if nothing arrives sooner: a duration ('30m', '1d') or an " +
        "ISO-8601 instant.",
    ),
});

export const resetSchema = z.object({
  reason: z.string().min(1).describe("One sentence: why the run has to start over."),
});

/** Longest `archmax_raise` code: a token a host branches on, not a second reason. */
export const MAX_RAISE_CODE = 64;

export const raiseSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, "a non-empty code is required")
    .max(MAX_RAISE_CODE, `at most ${MAX_RAISE_CODE} characters`)
    // A refinement, not a `pattern`: enforced here without asking every
    // OpenAI-compatible endpoint to accept the keyword in a tool schema.
    .refine((code) => !/[\r\n]/.test(code), "one line, no line break")
    .describe("Short token naming what failed, e.g. 'orders-unavailable'."),
  reason: z
    .string()
    .trim()
    .min(1, "a non-empty reason is required")
    .describe("One or two sentences: what failed, and why the work cannot be completed."),
});

export const getVariablesSchema = z.object({
  name: z.string().optional().describe("Variable to read; omit or leave empty for all."),
  path: z
    .string()
    .optional()
    .describe("Dotted path into the value, e.g. 'items.0.sku' or 'items.-1.sku' (last)."),
});

export const setVariablesSchema = z.object({
  variables: z.record(z.string(), z.unknown()).describe("Values keyed by name; whole values only."),
  lock: z.boolean().optional().describe("Lock them permanently."),
});

/**
 * What `archmax_set_variables` says about the reserved `title`, to a session
 * that names itself. A sub-workflow's child does not (see `platformPromptFor`),
 * so its description leaves the sentence out.
 */
const TITLE_GUIDANCE =
  " `title` is reserved for a short single-line label naming this run's task: set it " +
  "early, rename it only when the whole conversation has moved to a different subject " +
  "(a follow-up on the same one keeps it), and never lock it.";

/**
 * Every control tool, in registration order. Descriptions are paid for on every
 * model call, so they say only what the model cannot infer; the advance tool
 * does not repeat the transition catalog the prompt's graph section renders.
 * `child` marks a sub-workflow's child session, which is not asked for a title.
 */
export function createControlTools(opts: { child?: boolean } = {}): StructuredTool[] {
  return [
    declaration(
      ADVANCE_TOOL,
      "Advance the workflow to the next state. Pick `to` from the current state's " +
        "transitions in the graph section above (a slug, never a title). The runtime " +
        "validates the edge, then unlocks the next state's tools.",
      advanceSchema,
    ),
    declaration(
      RESET_TOOL,
      "Start the workflow over from the state the conversation began in, keeping the " +
        "conversation and any work already written. Use it when this state cannot serve " +
        "what was asked: a wrong branch, a path no transition from here reaches, or a " +
        "follow-up arriving in a terminal state the run moved into and finished in. Call it " +
        "before answering, not after. Not needed when this state can serve the message, and " +
        "never from the state the conversation began in.",
      resetSchema,
    ),
    declaration(
      WAIT_TOOL,
      "Pause the run in this state until an external event arrives (a callback, a webhook, " +
        "a message someone sends in their own time). The run stays open here: when the event " +
        "is delivered you continue in this same state with what it carried. Use it instead of " +
        "ending your turn when the work cannot proceed until something reaches you. Set " +
        "'until' when you are waiting for a time rather than an event; an earlier event still " +
        "resumes you. This does NOT request a human decision, approval or review: those " +
        `belong to a human node, which you reach with ${ADVANCE_TOOL} and which the runtime ` +
        "parks and presents on its own. This tool moves the run nowhere.",
      waitSchema,
    ),
    declaration(
      RAISE_TOOL,
      "End this session as a failure, from any state. Call it when the task cannot be " +
        "completed and recovering has been tried (a retry, another tool or approach), in " +
        "the same message as your explanation to the person: a session that ends with a " +
        "reply alone is a success, so a reply that only explains the failure reports it as " +
        "one. Never call it to finish work that worked. Call it alone, with no other tool " +
        "call in the same message; anything the person should read goes in that message's " +
        `text. It is not how you wait (${WAIT_TOOL}), go back (${RESET_TOOL}) or have a ` +
        "person decide (a human state).",
      raiseSchema,
    ),
    declaration(
      GET_VARIABLES_TOOL,
      "Read the run's variables. Omit `name` for all of them; pass `path` to drill " +
        "into a structured value instead of pulling it whole into context.",
      getVariablesSchema,
    ),
    declaration(
      SET_VARIABLES_TOOL,
      "Record facts for the rest of the run; values may be structured. Pass " +
        "`lock: true` to make one permanent — required for anything a tool guard " +
        "reads. Writing a locked variable is refused, not ignored." +
        (opts.child ? "" : TITLE_GUIDANCE),
      setVariablesSchema,
    ),
  ];
}

// --- archmax_advance -----------------------------------------------------------

/** One move along a declared edge, as a trail step and a park will record it. */
export interface Move {
  to: string;
  /** Who moved the session: its agent, a grader state or a code state. */
  kind: MoveKind;
  reason: string;
  /** Attached evidence paths, already validated; only into a human state. */
  evidence?: readonly string[];
}

/**
 * The update a move commits — the target position, the trail step, a cleared
 * rejection marker and a fresh turn budget — plus, into a human state, the park
 * record opened in its closing phase. The one derivation every mover shares: the
 * session's agent through {@link handleAdvance}, and an automated state's run.
 * Messages are the caller's (a tool reply, a runtime note).
 */
export function transitionUpdate(
  machine: WorkflowMachine,
  state: unknown,
  move: Move,
): { update: WorkflowUpdate; park?: PendingDecision } {
  const fields = readWorkflowState(state);
  const step: TrailStep = { to: move.to, kind: move.kind, reason: move.reason, ts: Date.now() };
  const update: WorkflowUpdate = {
    workflowState: move.to,
    // A successful transition clears an earlier rejection marker and starts the target's turn budget afresh.
    ...NO_PENDING_FAILURE,
    auditTrail: [step],
  };
  if (!machine.isHumanState(move.to)) return { update };
  // Into a human state: the park record is committed with the transition, so a
  // process that dies before the closing turn still sees a parked session.
  const seq = (fields.decisionCount ?? 0) + 1;
  const park = decisionRecordFor(machine, move.to, seq, move.evidence ?? []);
  return {
    update: {
      ...update,
      pendingDecision: park,
      decisionCount: seq,
      status: WORKFLOW_STATUSES.awaitingDecision,
      parkPhase: "closing",
    },
    park,
  };
}

/**
 * Why `from` may not be left for `to` right now, or `undefined` when it may: the
 * kernel's transition verdict — the state's `requires` against `variables`, then
 * the declared edge. Every refusal is recoverable: the mover sets what is owed,
 * or picks a valid target.
 */
export function transitionRefusal(
  machine: WorkflowMachine,
  from: string,
  to: string,
  variables: VariableStore,
): string | undefined {
  const verdict = decide(machine, { kind: "transition", from, to }, [], undefined, variables);
  return verdict.decision === "block" ? (verdict.reason ?? `cannot advance from '${from}' to '${to}'.`) : undefined;
}

/**
 * Evidence an advance attaches, validated for the target and the state that
 * attaches it: accepted only into a human state, and only paths `from` itself
 * could read. A path under a mount the state does not have is refused, so an
 * approver is shown nothing the attaching state was kept from.
 */
export function advanceEvidence(
  machine: WorkflowMachine,
  from: string,
  to: string,
  attached: readonly string[],
  mounts: MountPrefixes = NO_MOUNTS,
): EvidenceValidation {
  if (attached.length === 0) return { ok: true, paths: [] };
  if (!machine.isHumanState(to)) {
    return {
      ok: false,
      reason:
        `evidence can only be attached when advancing into a human decision state, and '${to}' ` +
        `is not one — nothing would present it. Call again without 'evidence'.`,
    };
  }
  const evidence = validateAdvanceEvidence(attached, mounts);
  if (!evidence.ok) return evidence;
  for (const path of evidence.paths) {
    const mount = mountNameOf(path, mounts);
    if (mount == null || machine.mountReachable(from, mount, mounts)) continue;
    return {
      ok: false,
      reason:
        `evidence path '${path}' is under the mount '${mount}', which state '${from}' does not ` +
        `have. Attach only what this state can read.`,
    };
  }
  return evidence;
}

export interface AdvanceRequest {
  /** Tool call id, echoed on the resulting ToolMessage. */
  toolCallId: string;
  args: Record<string, unknown>;
  /** Checkpointed agent state at the time of the call. */
  state: unknown;
}

export interface AdvanceOutcome {
  message: Command | ToolMessage;
  moved?: {
    from: string;
    to: string;
    reason: string;
    /** The decision record committed when `to` is a human state. */
    park?: PendingDecision;
  };
}

/**
 * Service the session's agent's `archmax_advance`: validate the arguments, the
 * evidence and the transition, then commit {@link transitionUpdate} with the
 * reply the agent reads. A refusal leaves the session exactly where it was — no
 * trail step — and replies without erroring the message, so the agent corrects
 * the call rather than reading a failed run.
 */
export function handleAdvance(
  opts: { machine: WorkflowMachine; mountPrefixes?: MountPrefixes },
  request: AdvanceRequest,
): AdvanceOutcome {
  const reply = (text: string) => toolReply(ADVANCE_TOOL, request.toolCallId, text);
  const parsed = advanceSchema.safeParse(request.args);
  if (!parsed.success) {
    return {
      message: refusal(ADVANCE_TOOL, request.toolCallId, `${ADVANCE_TOOL} rejected: invalid arguments — ${schemaIssues(parsed.error)}`),
    };
  }
  const { to, reason } = parsed.data;

  // Evidence is settled before the transition is attempted, so a refused
  // attachment leaves the run exactly where it was.
  const from = currentWorkflowState(request.state, opts.machine.entry);
  const evidence = advanceEvidence(opts.machine, from, to, parsed.data.evidence ?? [], opts.mountPrefixes);
  if (!evidence.ok) return { message: refusal(ADVANCE_TOOL, request.toolCallId, `${ADVANCE_TOOL} rejected: ${evidence.reason}`) };

  const refused = transitionRefusal(opts.machine, from, to, readVariables(request.state));
  if (refused) return { message: reply(`${ADVANCE_TOOL} rejected: ${refused}`) };

  const { update, park } = transitionUpdate(opts.machine, request.state, {
    to,
    kind: "agent",
    reason,
    evidence: evidence.paths,
  });
  return {
    message: commit({
      ...update,
      messages: [reply(`Advanced to state '${to}'. You may now use the tools allowed in this state.`)],
    }),
    moved: { from, to, reason, ...(park ? { park } : {}) },
  };
}

// --- archmax_wait ----------------------------------------------------------------

/** The accepted `until` forms, quoted verbatim in every rejection. */
export const WAIT_UNTIL_FORMS = `${WAIT_DURATION_FORM} or an absolute ISO-8601 instant ('2026-08-13T09:00:00Z')`;

export type WaitUntilResult =
  | { resumeAt: string; error?: undefined }
  | { resumeAt?: undefined; error: string };

/**
 * Resolve `until` against `now` (epoch ms) to an absolute instant: the
 * checkpoint outlives the process, so "1d" read tomorrow means nothing. Fails
 * closed — an unreadable `until` is refused, because a park that silently loses
 * its schedule is a run nothing ever wakes. An instant in the past means "due now".
 */
export function resolveWaitUntil(until: string, now: number): WaitUntilResult {
  const value = until.trim();
  if (value === "") return { error: "'until' is empty." };
  const duration = parseWaitDuration(value);
  if (duration !== undefined) return { resumeAt: new Date(now + duration).toISOString() };
  if (isWaitDurationShaped(value)) return { error: `'until' must be a positive duration; got '${value}'.` };
  // Only ISO-8601-shaped input is tried as an instant: `Date.parse` accepts loose, locale-dependent forms.
  if (/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(value)) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return { resumeAt: new Date(parsed).toISOString() };
  }
  return { error: `'until' value '${value}' is neither a duration nor an instant.` };
}

export interface WaitRequest {
  toolCallId: string;
  args: Record<string, unknown>;
  state: unknown;
}

export interface WaitOutcome {
  message: Command | ToolMessage;
  park?: PendingInput;
  /** Set when the state's `maxParks` refused the park; committed as `rejected`. */
  exhausted?: string;
}

/**
 * Service a wait call: commit the pending-input record and open the park. The
 * phase is `closing` when the model has said nothing since the person's last
 * message (it owes them one), `suspend` when its question already is the
 * message. An exhausted park budget is committed as `rejected`.
 */
export function handleWait(machine: WorkflowMachine, request: WaitRequest): WaitOutcome {
  const refuse = (text: string) => ({ message: refusal(WAIT_TOOL, request.toolCallId, text) });
  const parsed = waitSchema.safeParse(request.args);
  if (!parsed.success) {
    return refuse(
      `${WAIT_TOOL} rejected: a non-empty 'reason' is required — say what the run is waiting for.`,
    );
  }
  const at = Date.now();
  let resumeAt: string | undefined;
  if (parsed.data.until !== undefined) {
    const resolved = resolveWaitUntil(parsed.data.until, at);
    if (resolved.error) {
      return refuse(`${WAIT_TOOL} rejected: ${resolved.error} Expected ${WAIT_UNTIL_FORMS}.`);
    }
    resumeAt = resolved.resumeAt;
  }

  const fields = readWorkflowState(request.state);
  const slug = currentWorkflowState(request.state, machine.entry);
  const counts = fields.parkCounts ?? {};
  const soFar = counts[slug] ?? 0;
  const maxParks = machine.spec.states[slug]?.budget?.maxParks;
  if (maxParks != null && soFar + 1 > maxParks) {
    const reason =
      `state '${slug}' exhausted its park budget (maxParks: ${maxParks}) — it asked to ` +
      `wait again for: ${parsed.data.reason}`;
    return {
      message: commit({
        rejected: reason,
        messages: [refusal(WAIT_TOOL, request.toolCallId, `${WAIT_TOOL} rejected: ${reason}`)],
      }),
      exhausted: reason,
    };
  }

  const park = inputRecordFor(machine, slug, parsed.data.reason, resumeAt);
  const messages: unknown[] = (request.state as { messages?: unknown[] })?.messages ?? [];
  return {
    message: commit({
      pendingInput: park,
      status: WORKFLOW_STATUSES.awaitingInput,
      parkPhase: spokeSinceLastHumanMessage(messages) ? "suspend" : "closing",
      replyOnly: null,
      ...NO_PENDING_FAILURE,
      // Counted at the park that happened: a request the budget refused never becomes a park.
      parkCounts: { ...counts, [slug]: soFar + 1 },
      messages: [
        toolReply(
          WAIT_TOOL,
          request.toolCallId,
          `Waiting in state '${slug}'. The run is parked here and will continue in ` +
            `this same state when an event is delivered; stop working now.` +
            (resumeAt
              ? ` Nothing is scheduled by the runtime: ${resumeAt} is recorded for whoever ` +
                `wakes the run, and an earlier event resumes you just the same.`
              : ""),
        ),
      ],
    }),
    park,
  };
}

// --- archmax_reset ---------------------------------------------------------------

/** The state a reset returns to: the recorded entry state, else re-resolved from the trigger (older checkpoints). */
export function entryStateOf(
  state: Pick<WorkflowStateFields, "entryState" | "trigger">,
  machine: WorkflowMachine,
): string {
  if (state.entryState) return state.entryState;
  const triggerId = state.trigger?.id;
  return (triggerId ? machine.startStateForTrigger(triggerId) : undefined) ?? machine.entry;
}

export interface ResetRequest {
  toolCallId: string;
  args: Record<string, unknown>;
  state: unknown;
}

export interface ResetOutcome {
  message: Command | ToolMessage;
  moved?: { from: string; to: string };
}

/**
 * Service a reset: move back to the entry state. Evidence — messages, files,
 * variables, the trail — is left alone: a reset moves the machine, not the
 * history.
 */
export function handleReset(machine: WorkflowMachine, request: ResetRequest): ResetOutcome {
  const parsed = resetSchema.safeParse(request.args);
  if (!parsed.success) {
    return {
      message: refusal(
        RESET_TOOL,
        request.toolCallId,
        `${RESET_TOOL} rejected: a non-empty 'reason' is required — say why the run has to start over.`,
      ),
    };
  }
  const from = currentWorkflowState(request.state, machine.entry);
  const entry = entryStateOf(readWorkflowState(request.state), machine);
  // The locks this run set are released, each value kept; the host's stay. A
  // boundary write is the only one the merge accepts over a lock.
  const released = Object.entries(readVariables(request.state)).filter(
    ([, held]) => held.locked && held.lockedBy === "agent",
  );
  return {
    message: commit({
      workflowState: entry,
      ...NO_PENDING_FAILURE,
        auditTrail: [{ to: entry, kind: "reset", reason: parsed.data.reason, ts: Date.now() } satisfies TrailStep],
      ...(released.length > 0
        ? {
            variables: Object.fromEntries(
              released.map(([name, held]) => [name, { value: held.value, locked: false, reseed: true }]),
            ),
          }
        : {}),
      messages: [
        toolReply(
          RESET_TOOL,
          request.toolCallId,
          `Reset to state '${entry}'. Earlier work in the conversation and in scratchpad/ is ` +
            `untouched.` +
            (released.length > 0
              ? ` The locks you set are released: ${released.map(([name]) => `'${name}'`).join(", ")} can be written again.`
              : ""),
        ),
      ],
    }),
    moved: { from, to: entry },
  };
}

// --- archmax_raise ---------------------------------------------------------------

export interface RaiseRequest {
  toolCallId: string;
  args: Record<string, unknown>;
  /** Checkpointed agent state at the time of the call, its messages included. */
  state: unknown;
}

export interface RaiseOutcome {
  message: Command | ToolMessage;
  /** The record committed when the raise was accepted. */
  raised?: RaiseRecord;
}

/**
 * How many tool calls the assistant message carrying `toolCallId` makes: that
 * message, else (a call without an id) the latest one making any.
 */
function callsInMessageOf(state: unknown, toolCallId: string): number {
  const messages = (state as { messages?: unknown[] } | undefined)?.messages;
  if (!Array.isArray(messages)) return 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const calls = (messages[i] as { tool_calls?: unknown } | undefined)?.tool_calls;
    if (!Array.isArray(calls) || calls.length === 0) continue;
    if (!toolCallId || calls.some((c) => (c as { id?: unknown } | undefined)?.id === toolCallId)) {
      return calls.length;
    }
  }
  return 0;
}

/**
 * Service a raise: end the session as a failure in the state it was called in.
 * Commits the record and `status: failed`, and drops a pending rejection — the
 * agent's own account of the failure is what the session ends with. The turn
 * ends at the next model hook; nothing routes and nothing further runs. Refused,
 * with the session left in place, for invalid arguments or a message making other
 * calls: those run concurrently, so a raise beside them could not mean one thing.
 */
export function handleRaise(machine: WorkflowMachine, request: RaiseRequest): RaiseOutcome {
  const refuse = (text: string) => ({ message: refusal(RAISE_TOOL, request.toolCallId, text) });
  const parsed = raiseSchema.safeParse(request.args);
  if (!parsed.success) {
    return refuse(`${RAISE_TOOL} rejected: invalid arguments — ${schemaIssues(parsed.error)}`);
  }
  const siblings = callsInMessageOf(request.state, request.toolCallId) - 1;
  if (siblings > 0) {
    return refuse(
      `${RAISE_TOOL} rejected: this message makes ${siblings} other tool ` +
        `call${siblings === 1 ? "" : "s"}, and a raise ends the session, so it has to stand ` +
        `alone. Nothing was raised. If the task still cannot be completed once their ` +
        `results are in, call ${RAISE_TOOL} again on its own.`,
    );
  }
  const raised: RaiseRecord = {
    code: parsed.data.code,
    reason: parsed.data.reason,
    state: currentWorkflowState(request.state, machine.entry),
  };
  return {
    message: commit({
      raised,
      status: WORKFLOW_STATUSES.failed,
      ...NO_PENDING_FAILURE,
      messages: [
        toolReply(
          RAISE_TOOL,
          request.toolCallId,
          `Raised '${raised.code}': the session has ended as failed in state ` +
            `'${raised.state}'. Nothing further runs this turn.`,
        ),
      ],
    }),
    raised,
  };
}

// --- Variables ------------------------------------------------------------------

/** An optional string argument; `""` or whitespace means "not given", as models often send it. */
function optionalArg(value: string | undefined | null): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function known(store: VariableStore): string {
  const names = Object.keys(store).sort();
  return names.length > 0 ? names.join(", ") : "(none set yet)";
}

export interface VariableToolRequest {
  toolCallId: string;
  args: Record<string, unknown>;
  state: unknown;
}

/** Service an `archmax_get_variables` call against the checkpointed store. */
export function handleGetVariables(request: VariableToolRequest): ToolMessage {
  const reply = (content: string) => toolReply(GET_VARIABLES_TOOL, request.toolCallId, content);
  const refuse = (text: string) => refusal(GET_VARIABLES_TOOL, request.toolCallId, text);
  const parsed = getVariablesSchema.safeParse(request.args);
  if (!parsed.success) return refuse(`${GET_VARIABLES_TOOL} rejected: invalid arguments.`);
  const store = readVariables(request.state);
  const name = optionalArg(parsed.data.name);
  const path = optionalArg(parsed.data.path);

  if (name === undefined) {
    const all = Object.fromEntries(
      Object.entries(store).map(([key, entry]) => [key, { value: entry.value, locked: entry.locked }]),
    );
    return reply(JSON.stringify(all, null, 2));
  }
  const entry = store[name];
  if (entry === undefined) return refuse(`Variable '${name}' is not set. Set: ${known(store)}.`);
  if (path === undefined) return reply(JSON.stringify({ value: entry.value, locked: entry.locked }, null, 2));

  const resolved = resolvePath(entry.value, path.split("."));
  // No fallback to the whole value: returning something other than what was asked invites acting on it.
  if (resolved === undefined) return refuse(`Path '${path}' does not resolve against variable '${name}'.`);
  return reply(JSON.stringify({ value: resolved }, null, 2));
}

export interface SetVariablesOutcome {
  message: ToolMessage;
  /** The delta to commit, absent when the call was refused. */
  delta?: VariableStore;
  /** Names written, for the lifecycle event. */
  written?: string[];
  locked?: boolean;
}

/**
 * Service an `archmax_set_variables` call. Atomic: one rejected key refuses the
 * whole call. Given the `machine`, a write of a **typed** return of the current
 * turn's trigger is held to its declared type here, where the agent can still
 * correct it; every other name is written whatever it holds.
 */
export function handleSetVariables(
  request: VariableToolRequest,
  machine?: WorkflowMachine,
  /** Why a `file` return being written names no file the session may read ({@link fileReturnsRefusal}). */
  fileRefusal?: string,
): SetVariablesOutcome {
  const refuse = (text: string) => ({ message: refusal(SET_VARIABLES_TOOL, request.toolCallId, text) });
  const parsed = setVariablesSchema.safeParse(request.args);
  if (!parsed.success) {
    return refuse(`${SET_VARIABLES_TOOL} rejected: invalid arguments — ${schemaIssues(parsed.error)}`);
  }
  const store = readVariables(request.state);
  const { variables, lock } = parsed.data;
  const names = Object.keys(variables);
  if (names.length === 0) return refuse(`${SET_VARIABLES_TOOL} rejected: no variables given.`);

  for (const name of names) {
    if (!VARIABLE_NAME_PATTERN.test(name)) {
      const hint = name.includes(".") ? " Variables are written whole — there is no sub-path write." : "";
      return refuse(
        `${SET_VARIABLES_TOOL} rejected: '${name}' is not a valid variable name (lowercase ` +
          `letters, digits and underscores, starting with a letter).${hint} Nothing was written.`,
      );
    }
    if (store[name]?.locked) {
      return refuse(
        `${SET_VARIABLES_TOOL} rejected: '${name}' is locked and cannot be changed ` +
          `(current value: ${JSON.stringify(store[name]?.value)}). Nothing was written.`,
      );
    }
    // An owned variable is decided in its owner alone, and stays changeable there.
    const owner = machine?.ownerOf(name);
    if (owner !== undefined && owner !== currentWorkflowState(request.state, machine!.entry)) {
      return refuse(
        `${SET_VARIABLES_TOOL} rejected: '${name}' belongs to state '${owner}': only '${owner}' can ` +
          `change it. Go back to '${owner}' to change it. Nothing was written.`,
      );
    }
    if (owner !== undefined && lock === true) {
      return refuse(
        `${SET_VARIABLES_TOOL} rejected: '${name}' belongs to this state, '${owner}', so it stays ` +
          `changeable here and cannot be locked. Retry without \`lock\`. Nothing was written.`,
      );
    }
    if (name === TITLE_VARIABLE) {
      // Refused, not silently dropped: an agent that believes it locked the title must not be lied to.
      if (lock === true) {
        return refuse(
          `${SET_VARIABLES_TOOL} rejected: '${TITLE_VARIABLE}' is never locked — it names the ` +
            `task this run is doing, and it has to stay correctable when the task changes. ` +
            `Retry without \`lock\`. Nothing was written.`,
        );
      }
      const problem = titleWriteError(variables[name]);
      if (problem) return refuse(`${SET_VARIABLES_TOOL} rejected: ${problem} Nothing was written.`);
    }
  }

  // A path guard substituting a variable whole (`${{dir}}/**`) cannot resolve a
  // value naming no path, so such a write is refused here, where it can be corrected.
  const guarded = machine ? pathGuardVariables(machine) : new Set<string>();
  const rootValued = names.find((name) => guarded.has(name) && isRootPathValue(variables[name]));
  if (rootValued !== undefined) {
    return refuse(
      `${SET_VARIABLES_TOOL} rejected: '${rootValued}' is used in a path guard, and ` +
        `${JSON.stringify(variables[rootValued])} names no path (empty, '.' or '/'). Set it to a ` +
        `directory or file below the workspace root. Nothing was written.`,
    );
  }

  const mistyped = machine ? mistypedReturns(machine, request.state, variables) : undefined;
  if (mistyped) return refuse(`${SET_VARIABLES_TOOL} rejected: ${mistyped} Nothing was written.`);
  if (fileRefusal) return refuse(`${SET_VARIABLES_TOOL} rejected: ${fileRefusal} Nothing was written.`);

  const locked = lock === true;
  const delta: VariableStore = {};
  for (const [name, value] of Object.entries(variables)) {
    delta[name] =
      name === TITLE_VARIABLE
        ? { value: normalizeTitle(value as string), locked: false }
        : { value, locked, ...(locked ? { lockedBy: "agent" as const } : {}) };
  }
  return {
    message: toolReply(
      SET_VARIABLES_TOOL,
      request.toolCallId,
      `Set ${names.join(", ")}${locked ? " (locked)" : ""}.`,
    ),
    delta,
    written: names,
    locked,
  };
}

/**
 * Why a write breaks the declared type of a return of the current turn's
 * trigger, or `undefined`. Only the names being written that a typed return
 * names are checked; an untyped return and an undeclared name are free.
 */
function mistypedReturns(
  machine: WorkflowMachine,
  state: unknown,
  variables: Record<string, unknown>,
): string | undefined {
  const trigger = readWorkflowState(state).trigger?.id;
  if (!trigger) return undefined;
  const typed = (machine.signatureForTrigger(trigger)?.returns ?? []).filter(
    (entry) => entry.type && Object.hasOwn(variables, entry.name),
  );
  const invalid = signatureValueIssues(typed, variables).filter((issue) => issue.kind === "invalid");
  if (invalid.length === 0) return undefined;
  const ruled = invalid.some((issue) => issue.kind === "invalid" && issue.rule);
  return (
    `trigger '${trigger}' declares ${invalid.length === 1 ? "this return" : "these returns"} typed: ` +
    `${invalid.map((issue) => issue.message).join("; ")}. Write a value of the declared type` +
    `${ruled ? " that meets its rules" : ""}.`
  );
}

/**
 * Why a write names, for a `file` return of the current turn's trigger, a path
 * that is a folder, holds nothing, or the session may not read — or
 * `undefined`. Asynchronous, so it is decided before the write and handed to
 * {@link handleSetVariables}; a value of the wrong shape is
 * {@link mistypedReturns}' to refuse.
 */
export async function fileReturnsRefusal(
  machine: WorkflowMachine,
  state: unknown,
  args: Record<string, unknown>,
  check: FileValueCheck,
): Promise<string | undefined> {
  const trigger = readWorkflowState(state).trigger?.id;
  const written = args.variables;
  if (!trigger || !written || typeof written !== "object" || Array.isArray(written)) return undefined;
  const values = written as Record<string, unknown>;
  const entries = (machine.signatureForTrigger(trigger)?.returns ?? []).filter(
    (entry) => entry.type === "file" && Object.hasOwn(values, entry.name),
  );
  if (entries.length === 0) return undefined;
  const issues = await fileValueIssues(entries, values, check);
  if (issues.length === 0) return undefined;
  return (
    `trigger '${trigger}' declares ${issues.length === 1 ? "this return" : "these returns"} as a file: ` +
    `${issues.map((issue) => issue.message).join("; ")}. Write the file first, or name one this session may read.`
  );
}

/** Wrap an `archmax_set_variables` outcome as the update that commits its delta. */
export function setVariablesCommand(outcome: SetVariablesOutcome): Command | ToolMessage {
  if (!outcome.delta) return outcome.message;
  return commit({ variables: outcome.delta, messages: [outcome.message] });
}

export { unmetRequirements } from "../kernel/kernel.js";

/**
 * The rule a call is blocked by when an argument names a variable that is not
 * set — refused before the kernel is asked, so it has no kernel rule of its own.
 */
export const UNRESOLVED_ARGUMENT_RULE = "unresolved-argument";

/**
 * The wording for a `${{…}}` reference in the agent's own tool arguments that
 * could not be resolved: a correctable refusal carrying the two fixes it might
 * need — discover what is set, or escape a reference meant as literal text.
 */
export function unresolvedArgumentMessage(failure: UnresolvedGlob): string {
  // A function replacer: `$$` in a string replacement is itself an escape for `$`.
  const escaped = failure.reference.replace("${{", () => "$${{");
  return (
    `Call refused before it ran: the argument reference ${failure.reference} could not be ` +
    `resolved — ${failure.detail}. Nothing was called and no partial value was delivered. ` +
    `Check what is set with \`${GET_VARIABLES_TOOL}\`, then retry with a reference that ` +
    `resolves — or, if you meant the literal text, write it as ${escaped}.`
  );
}
