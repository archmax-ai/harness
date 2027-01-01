/**
 * Assembly: `createAgent` and its parameters.
 *
 * Takes Deep Agents' parameters verbatim and adds `workflow`: omit it for a
 * plain Deep Agent, supply it and the same agent is governed by that machine.
 * Every file the assembly reads — machine spec, system prompt, code-state and
 * agent scripts — is served through a configured backend, never via direct `fs`, and
 * the authored governance plane is served by a *separate* backend the agent's
 * workspace has no route to.
 */
import { randomUUID } from "node:crypto";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { mergeConfigs, type RunnableConfig } from "@langchain/core/runnables";
import type { StructuredTool } from "@langchain/core/tools";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import type { AgentMiddleware } from "langchain";
import type { BackendProtocolV2, CreateDeepAgentParams } from "deepagents";
import {
  AGENT_DEFAULT_CONFIG,
  ArchmaxAgent,
  type Agent,
  type AgentMembers,
  type TurnInput,
  type WorkflowSurface,
} from "../agent.js";
import { sessionMessages, type CompiledAgentGraph, type MessageCheckpoints } from "../core/deepagents.js";
import { consoleEventHandler, createWorkflowEventEmitter, type WorkflowEventHandler } from "../core/events.js";
import type { MountSpec } from "../core/mounts.js";
import type { SessionStore } from "../core/session-store.js";
import { DEFAULT_SKILL_SOURCES, discoverSkills, skillPrefixes } from "../core/skills.js";
import { createUsageTracker, type Pricing } from "../core/usage.js";
import { createWorkspaceContext } from "../core/workspace-context.js";
import {
  createChatModel,
  loadDotenv,
  loadEnv,
  defaultModelFactory,
  loadPricingEnv,
  type AgentEnv,
  type ModelFactory,
} from "../env.js";
import type { GovernanceRule } from "../kernel/kernel.js";
import {
  loadMachineSpec,
  WorkflowDisabledError,
  WorkflowLoadError,
  type LoadSpecResult,
} from "../machine/load-spec.js";
import { WorkflowMachine } from "../machine/machine.js";
import { assertNoReservedToolNames } from "../machine/tool-names.js";
import { resolveToolPaths, type ToolPaths } from "../machine/tool-paths.js";
import { resolveToolConnections } from "../machine/tool-connections.js";
import { modelSelectionKey, type ModelSelection } from "../machine/types.js";
import { toolPathsFromMetadata } from "../workflow/agent-tools.js";
import type { ImageReadOptions } from "./image-reads.js";
import { DEFAULT_TRIGGER_ID, resolveTrigger, type TriggerInput } from "../machine/triggers.js";
import { buildSeededVariables, VARIABLE_NAME_PATTERN } from "../machine/variables.js";
import { SEED_VARIABLES_KEY } from "../sessions/scope.js";
import {
  isRuntimeContractSupported,
  resolveRuntimeContract,
  UnsupportedRuntimeContractError,
} from "../runtime/contract.js";
import type { SandboxRuntime } from "../sandbox/runtime.js";
import {
  createArtifactEmitter,
  createSessionOperations,
  createSpecSnapshotReader,
} from "../sessions/operations.js";
import { resolveSession } from "../sessions/resolve.js";
import {
  decide,
  deliver,
  EmptyMessageError,
  InvalidTurnFileError,
  outcomeOf,
  reply,
  resume,
  settle,
  type DeliverySource,
} from "../sessions/resume.js";
import { createSessionFiles, isPlainFileName } from "../core/attachments.js";
import { turnAnchorOf } from "../core/messages.js";
import { BackendCheckpointSaver } from "../workflow/checkpointer.js";
import { DEFAULT_WORKFLOW, workflowPaths } from "../workflow/paths.js";
import { createPlainTurnRunner } from "../workflow/turn-runner.js";
import { Telemetry } from "../core/telemetry.js";
import { composeGoverned, renderSystemPrompt, sessionBinder, type AssemblyContext } from "./compose.js";
import { createDelegationRegistry } from "./delegation-registry.js";
import { composePlain } from "./plain.js";
import { parseClock } from "../core/clock.js";


/**
 * Workspace composition, grouped. `rootDir`, `mounts` and `sessionStore` all
 * answer one question — where this agent's files come from and where its
 * sessions go — and none of them exists in Deep Agents.
 */
export interface AgentWorkspaceParams {
  /**
   * Agent workspace root used by the default filesystem backend. Defaults to
   * the consumer's current working directory (the repository's
   * `examples/customer-support` is the reference workspace).
   */
  rootDir?: string;
  /**
   * Authored mounts as a `CompositeBackend` route table: key → backend, or
   * `{ backend, readOnly }`. A key ending in `/` is a directory mount; a key
   * without one (`"/AGENTS.md"`) is an exact-path file mount. Mounts are
   * read-only unless declared otherwise. Omitted on the default filesystem
   * backend, `defaultMounts(rootDir)` is applied — a convention, not a
   * constraint; spread it to extend. Omitted with a custom `backend`, nothing
   * authored is served: exposing it is an explicit act
   * (`mountSubtree(backend, "skills")`).
   */
  mounts?: Record<string, MountSpec>;
  /**
   * Physical storage for sessions — checkpoints, artifacts, scratchpad and
   * offloaded context. Build one with `createFilesystemSessionStore({ dir })`,
   * `createBackendSessionStore({ backend, prefix? })` or
   * `createMemorySessionStore()`. With the default backend this defaults to a
   * filesystem store at `<rootDir>/sessions`; with a custom `backend` it is
   * required — assembly throws `SessionStoreRequiredError` rather than inferring
   * storage.
   */
  sessionStore?: SessionStore;
}

/**
 * Parameters for {@link createAgent}.
 *
 * Every concept shared with LangChain Deep Agents keeps **Deep Agents' own name
 * and meaning** — `model`, `tools`, `systemPrompt`, `middleware`,
 * `backend`, `skills`, `checkpointer`, `store`, `interruptOn`, `name` — so a
 * `createDeepAgent` call ports by changing only the import, with one recorded
 * exception: there is no `subagents` parameter. An agent-facing subagent is not
 * a concept the archmax harness offers — grading is a **grader state** declared in
 * `workflow.yaml` and delegating work is a **sub-workflow** — so `task` is
 * disclosed to no state. The harness's concerns are otherwise strictly additive: `workflow`
 * (governance), `workspace` (file composition), `authoring` (the
 * governance-plane backend), and the extension points below.
 */
export interface CreateAgentParams {
  // --- Deep Agents parameters ---------------------------------------------
  /** Chat model; defaults to the env-configured OpenAI-compatible model. */
  model?: BaseChatModel;
  /**
   * Extra tools bound to the agent alongside the built-in sandbox and control
   * tools — e.g. resolved connector/MCP capabilities (see `toolsFromMap`).
   * Workflow governance still gates which of these the agent may call at any
   * given point; this only makes them exist as invokable functions.
   */
  tools?: StructuredTool[];
  /** Appended after the workspace's `AGENTS.md` in the system prompt. */
  systemPrompt?: string;
  /** Extra middleware appended after the runtime's own — the workflow instrumentation when governed (e.g. test mocks). Honoured on both paths. */
  middleware?: AgentMiddleware[];
  /**
   * Declares that authored content comes from somewhere other than the local
   * filesystem root — a store, sandbox, or remote Deep Agents backend. This
   * backend reaches the workspace only through `workspace.mounts`, and its
   * presence withdraws every zero-config default, so `workspace.sessionStore`
   * becomes required.
   */
  backend?: BackendProtocolV2;
  /**
   * Where the workspace's skills live, as **sources** read through the backend
   * — a parent directory of bundles (`"skills/"`) or a single bundle. Defaults
   * to `DEFAULT_SKILL_SOURCES` (`["skills/"]`). Pass `[]` for a workspace with
   * no skills.
   */
  skills?: string[];
  /**
   * LangGraph checkpointer — the custom-adapter escape hatch. Defaults to a
   * `BackendCheckpointSaver` that persists each session durably through the
   * session store (`<sessionId>/checkpoints/`), so sessions survive restarts
   * and can be listed and resumed. Supply a `MemorySaver` for ephemeral runs.
   */
  checkpointer?: BaseCheckpointSaver;
  /**
   * How the session's messages are checkpointed. `"delta"` (the default) is Deep
   * Agents' own: a checkpoint carries the messages only at a snapshot, and
   * reading them replays the checkpoints before it. `"whole"` puts the whole
   * list in every checkpoint, for a host that supplies a `checkpointer` whose
   * store keeps only a session's newest checkpoint or that reads a checkpoint
   * directly. One session is written under one of the two: a session written
   * as deltas loses the messages after its last snapshot when it is continued
   * under `"whole"`.
   */
  messageCheckpoints?: MessageCheckpoints;
  /** LangGraph store, passed through to the framework untouched. */
  store?: CreateDeepAgentParams["store"];
  /**
   * Framework-level interrupt configuration, passed through untouched. Distinct
   * from a workflow `type: human` state, which parks through the machine.
   */
  interruptOn?: CreateDeepAgentParams["interruptOn"];
  /** Agent name, passed through for tracing and display. */
  name?: string;
  /** Human-readable description, passed through to graph compilation. */
  description?: string;

  // --- harness additions ----------------------------------------------------------------
  /**
   * The governance layer: a named workflow under `workflows/<slug>/`. Omit it
   * and the result is a plain Deep Agent — no machine, no `archmax_advance`, no
   * per-state gating — and `agent.workflow` is `undefined`. A named workflow
   * with no loadable spec throws {@link WorkflowLoadError} rather than silently
   * returning an ungoverned agent.
   *
   * Omitted, the default workflow (`DEFAULT_WORKFLOW`) is still *looked for* on
   * the authoring backend, and governs the agent when found. Pass `false` for an
   * agent that is ungoverned **by declaration**: no spec is read, so a stray
   * `workflows/` tree under the resolved root cannot govern it.
   */
  workflow?: string | false;
  /** Where files come from and where sessions go. See {@link AgentWorkspaceParams}. */
  workspace?: AgentWorkspaceParams;
  /**
   * Backend serving the **authored governance plane** — machine specs,
   * `WORKFLOW.md` prose, code-state scripts, and cases. The agent's
   * workspace composite has no route to them. Defaults to `backend` when one is
   * supplied, else a filesystem backend over the resolved root. Handing it to a
   * *writable* mount fails assembly (`AuthoringBackendExposedError`).
   */
  authoring?: BackendProtocolV2;
  /** How a session is started when a turn names no trigger. Defaults to `{ id: "manual" }`. */
  trigger?: TriggerInput;
  /**
   * Variables seeded before any turn, keyed by name. Every seed is **locked**:
   * a host-supplied fact is exactly what a `${{name}}` guard should bind to. The
   * same seeds a delivery carries, the CLI takes (`--variables`) and a delegation
   * hands a child — one concept, one name.
   */
  variables?: Record<string, unknown>;
  /**
   * Where a firing's session id lives, as a dotted path over the variables
   * (`triggers.-1.conversationId`) — the same form a `triggers` entry declares,
   * applied to every firing this assembly resolves.
   */
  sessionPath?: string;
  /**
   * Supplies the chat model per role (`agent`, `judge`, `grader`) so the
   * runtime can run against any LangChain `BaseChatModel`. When both `model`
   * and `modelFactory` are given, `model` wins for the agent role.
   */
  modelFactory?: ModelFactory;
  /**
   * Tool names to treat as always-on: disclosed and permitted in every state,
   * whatever the workflow's `tools.allow_always` declares (a declared list
   * replaces the default tools, never these). A per-state `tools.allow` entry
   * naming one still narrows it, and the safety/policy rules still bind.
   */
  essentialTools?: string[];
  /**
   * The arguments of host tools that name workspace paths, and how each call
   * uses them, by tool name: `{ get_markdown: { path: "read" } }`. Every path
   * rule then governs those arguments as it governs the built-in file tools'.
   * A tool built with `toolsFromMap` may carry its declaration on its
   * descriptor (`paths`) instead; this option wins for a tool declared both
   * ways. Declaring a built-in tool's paths throws a `ToolPathsError`.
   */
  toolPaths?: Record<string, ToolPaths>;
  /**
   * The argument through which host tools take the connection a call runs through, by tool name:
   * `{ rest__request: "connection" }`. For a declared tool, an allow or forbid entry's
   * `connection` is part of what the entry matches, so a state grants one tool through several
   * connections by listing it once per connection, each entry with its own guards; a call that
   * leaves the argument out runs through the one connection its state grants the tool through.
   * Declaring a built-in tool, a reserved name or an empty argument throws a
   * `ToolConnectionsError`. A tool not declared is governed as though no entry named a connection.
   */
  toolConnections?: Record<string, string>;
  /**
   * Show the model the images it reads. Off by default, because a model without
   * vision rejects an image. On (`true`, or `{ maxBytes?, keep? }`), the model's
   * `read_file` of a PNG, JPEG, GIF or WebP answers with one line naming it, and
   * the image is added to each model request as a `user` message right after
   * that batch of tool results — read from the workspace per request, so the
   * bytes never enter the history, checkpoints, events or scripts. Every other
   * binary file stays refused.
   */
  images?: boolean | ImageReadOptions;
  /**
   * Custom governance rules inserted after the non-overridable safety rules and
   * the workflow `policy` rules, before the per-state `allow` defaults. A custom
   * rule may block a call a state would permit; it cannot loosen a safety rule.
   */
  policyRules?: GovernanceRule[];
  /** Script-execution backend for the sandbox tools and code-state scripts. Defaults to QuickJS. */
  sandboxRuntime?: SandboxRuntime;
  /**
   * Lifecycle event subscriber. When supplied, every runtime diagnostic is
   * delivered here as a typed event and the runtime writes nothing to the
   * console; when omitted, a default console subscriber renders them.
   */
  onEvent?: WorkflowEventHandler;
  /**
   * Where a running turn takes deliveries from: what arrived for a session while
   * its agent was working. The runtime calls `take(sessionId)` before each model
   * call of an agent state and once more when the turn is about to complete, and
   * applies what it is handed as a delivery into a park is applied — locked
   * variables, the trigger in force, an `[event]` note — each delivery once, by
   * its `sequence` (see `deliveredThrough` on the outcome and the session
   * summary). Governed sessions only; a child session takes none. The host owns
   * what is pending: the runtime holds no queue and schedules nothing.
   */
  deliveries?: DeliverySource;
  /**
   * Token prices in USD per 1M tokens, keyed by model id (`default` applies to
   * any). Makes `costUsd` appear on usage events, in artifacts and in the CLI
   * footer; without pricing, cost is omitted — never guessed. A function of the
   * declared model instead, for a host whose connections price one id differently.
   */
  pricing?: Pricing;
  /**
   * Pins the date and time a governed agent's prompt states as "now", for cases
   * and evaluations whose data carries dates: an ISO 8601 date (`2026-03-20`,
   * midnight UTC) or a date-time with `Z` or an offset. Every model call renders
   * that instant, in UTC, in place of the real time; recorded timestamps, a
   * park's `resumeAt` and the sandbox's `Date` stay real. Absent or empty, the
   * prompt shows the real time. A pinned production agent reasons as if no time
   * passes, which matters most across a park. A case's `clock:` key outranks it.
   */
  clock?: string;
}

/** Assemble an agent. See the module note. */
export async function createAgent(params: CreateAgentParams = {}): Promise<Agent> {
  const workspaceParams = params.workspace ?? {};
  loadDotenv(workspaceParams.rootDir);
  // The namespace is a guarantee, not a convention: a host tool wearing it is
  // refused before anything is assembled, on both paths.
  assertNoReservedToolNames(params.tools);
  // A pin that cannot be read fails assembly, before anything is composed.
  try {
    parseClock(params.clock ?? "");
  } catch (err) {
    throw new Error(`createAgent: 'clock' ${(err as Error).message}`, { cause: err });
  }
  // `false` declares the agent ungoverned: nothing is looked for. Otherwise a
  // named workflow — or the default — is read off the authoring backend.
  const governed = params.workflow !== false;
  const workflowName = params.workflow === false ? "" : (params.workflow ?? DEFAULT_WORKFLOW);
  const paths = workflowPaths(workflowName);

  // Root resolution and backend selection (session store as the workspace root +
  // read-only authored mounts) are the shared context's. A custom backend without a session store fails here.
  const { backend, workspace, authoring, sessionZone, sessionStore, mountPrefixes } =
    createWorkspaceContext({
      rootDir: workspaceParams.rootDir,
      backend: params.backend,
      ...(workspaceParams.mounts ? { mounts: workspaceParams.mounts } : {}),
      ...(workspaceParams.sessionStore ? { sessionStore: workspaceParams.sessionStore } : {}),
      ...(params.authoring ? { authoring: params.authoring } : {}),
    });

  // Sessions are durable by default: the checkpointer writes through the
  // session zone, so a session survives restarts and can be listed and resumed.
  const checkpointer = params.checkpointer ?? new BackendCheckpointSaver(workspace);

  // The usage tracker sits in the event chain so a session's totals are known
  // where artifacts are written; every event still reaches `onEvent` (or the
  // console).
  const usage = createUsageTracker({ onEvent: params.onEvent ?? consoleEventHandler });
  // The telemetry follows the same chain: the sites that move a session report
  // it there, and that is where a state visit's span opens and ends.
  const telemetry = new Telemetry();
  const emit = createWorkflowEventEmitter((event) => {
    telemetry.observe(event);
    usage.handler(event);
  });

  // Load the machine spec once from workflow.yaml (the sole spec source).
  const loaded: LoadSpecResult = governed
    ? await loadMachineSpec(authoring, paths)
    : { spec: null, issues: [], lint: [], body: "", specFile: paths.workflowYaml, usable: false };
  for (const issue of [...loaded.issues, ...loaded.lint]) {
    if (issue.kind !== "missing") emit({ type: "warning", scope: "workflow", message: issue.message });
  }

  // Skills are discovered once; the resolved registry is the single input to
  // what the kernel refuses, what the prompt names, and what a listing returns.
  const skillSources = params.skills ?? [...DEFAULT_SKILL_SOURCES];
  const skillRegistry = await discoverSkills(workspace, skillSources, emit);

  // Host tools' path declarations, from their descriptors and the option, resolved
  // once: every machine of this assembly, root and delegated, governs by them.
  const toolPaths = resolveToolPaths({ ...toolPathsFromMetadata(params.tools), ...params.toolPaths });
  // Likewise the host tools that take a connection, and the argument each takes it in.
  const toolConnections = resolveToolConnections(params.toolConnections);

  const machine =
    loaded.usable && loaded.spec
      ? WorkflowMachine.fromSpec(loaded.spec, params.essentialTools, toolPaths, toolConnections)
      : null;

  // Fail closed when governance was requested but cannot be loaded. The plain
  // agent remains for the unrequested-default case with no definition, and for
  // `workflow: false`.
  if (!machine && governed) {
    const fileMissing = loaded.issues.some((i) => i.kind === "missing");
    if (!fileMissing) throw new WorkflowLoadError(workflowName, loaded.specFile, "no valid machine spec");
    if (params.workflow !== undefined) {
      throw new WorkflowLoadError(workflowName, paths.workflowYaml, "no workflow.yaml found");
    }
  }

  // Enforce the runtime contract before any model-driven work.
  const runtimeContract = resolveRuntimeContract(machine?.spec.runtime);
  if (machine && !isRuntimeContractSupported(runtimeContract)) {
    throw new UnsupportedRuntimeContractError(runtimeContract);
  }

  // Models per role. `env` is a thunk, so `.env` variables are required only by
  // what actually reads them: a caller supplying an explicit `model` never loads it.
  let cachedEnv: AgentEnv | undefined;
  const env = (): AgentEnv => (cachedEnv ??= loadEnv());
  const model = params.model ?? (params.modelFactory ? params.modelFactory("agent", env) : createChatModel(env()));
  if (params.model === undefined && !params.modelFactory) {
    const { apiMode, reasoningEffort } = env();
    if (apiMode === "chat" && reasoningEffort) {
      emit({
        type: "warning",
        scope: "workflow",
        message:
          `ARCHMAX_REASONING_EFFORT is set, but ARCHMAX_API_MODE=chat sends no reasoning back: ` +
          `the model's reasoning is not kept between model calls. Use the default Responses API to keep it.`,
      });
    }
  }
  // The model a *state* runs on: a workflow may name one at either position
  // (`settings.model`, a state's `model`), resolved through the same factory seam
  // as every other model and memoized per distinct declaration, so one model is
  // built per declaration per assembly however many turns run on it.
  //
  // An explicit `model` outranks every declared id: a host that constructed an
  // instance means it, and the SDK cannot rebuild that instance under another id
  // without guessing at its provider. The composition says so once (see
  // `resolveStateModels`) rather than ignoring the declaration in silence.
  const modelFactory = params.modelFactory ?? defaultModelFactory;
  const agentModels = new Map<string, BaseChatModel>();
  const agentModel = (declared?: ModelSelection): BaseChatModel => {
    if (params.model !== undefined || declared === undefined) return model;
    const key = modelSelectionKey(declared);
    let resolved = agentModels.get(key);
    if (!resolved) {
      resolved = modelFactory("agent", env, declared.id, declared);
      agentModels.set(key, resolved);
    }
    return resolved;
  };
  // Pricing feeds `costUsd` on usage events (host option first, then env).
  const pricing = params.pricing ?? loadPricingEnv();
  // The model a grader state runs on: the `grader` role, asked for what its state
  // declares (else its workflow's `settings.model`), and memoized per distinct
  // declaration. A host's factory decides what the role and the declaration mean;
  // without one, an explicit `model` outranks every declaration as it does for the
  // agent, and otherwise the env-configured model runs as declared.
  const graderModels = new Map<string, BaseChatModel>();
  const graderModel = (declared?: ModelSelection): BaseChatModel => {
    const key = declared ? modelSelectionKey(declared) : "";
    let resolved = graderModels.get(key);
    if (!resolved) {
      resolved =
        !params.modelFactory && (params.model !== undefined || declared === undefined)
          ? model
          : modelFactory("grader", env, declared?.id, declared);
      graderModels.set(key, resolved);
    }
    return resolved;
  };

  const ctx: AssemblyContext = {
    params,
    workflowName,
    workspace,
    authoring,
    backend,
    sessionZone,
    sessionStore,
    mountPrefixes,
    checkpointer,
    emit,
    usage,
    telemetry,
    model,
    agentModel,
    declaredModels: params.model !== undefined ? "instance" : params.modelFactory ? "factory" : "env",
    graderModel,
    skillSources,
    skillRegistry,
    skillTable: skillPrefixes(skillRegistry),
    runtimeContract,
    ...(pricing ? { pricing } : {}),
    toolPaths,
    toolConnections,
  };

  const systemPrompt = await renderSystemPrompt(ctx, machine, loaded.body, { workflow: workflowName });
  if (skillRegistry.size > 0) emit({ type: "skills-loaded", names: [...skillRegistry.keys()] });

  // The session-level members every agent carries, governed or plain.
  const members = (graph: CompiledAgentGraph, release: (sessionId: string) => void, toolMocks: boolean): AgentMembers => {
    // The default saver also frees the session's checkpoints, which the store still holds; a
    // host's own checkpointer may hold the only copy, so it is left alone.
    const dispose = (sessionId: string) => {
      release(sessionId);
      if (checkpointer instanceof BackendCheckpointSaver) checkpointer.evict(sessionId);
    };
    return {
      dispose,
      runtimeContract,
      toolMocks,
      emitRunArtifacts: createArtifactEmitter({ graph, machine, workspace, workflowName, runtimeContract, usage, emit }),
      sessions: createSessionOperations({ checkpointer, graph, sessionStore, workspace, mountPrefixes, dispose }),
      getSpecSnapshot: createSpecSnapshotReader(workspace),
    };
  };

  if (!machine) {
    const plain = composePlain(ctx, systemPrompt);
    // Bound like a governed session: `configurable.thread_id` names the session
    // whose zone the agent's id-free paths resolve in.
    const driver = createPlainTurnRunner({ graph: plain.graph, bindSession: sessionBinder(ctx), telemetry: { telemetry } });
    return new ArchmaxAgent({
      graph: plain.graph,
      members: members(plain.graph, () => {}, plain.toolMocks),
      driver,
    });
  }

  const registry = createDelegationRegistry(ctx, machine);
  const composed = await composeGoverned(ctx, {
    machine,
    workflow: workflowName,
    systemPrompt,
    ...(params.trigger ? { trigger: params.trigger } : {}),
    ...(params.variables ? { variables: params.variables } : {}),
    registry,
  });
  const agentMembers = members(composed.graph, composed.dispose, composed.toolMocks);
  const { resumable, driver } = composed;

  // A turn's files: placed in the session's attachments, each seeding its variable with the path.
  const sessionFiles = createSessionFiles(backend, sessionBinder(ctx));
  const checkTurnFiles = (sessionId: string, turn: TurnInput): void => {
    for (const [variable, file] of Object.entries(turn.files ?? {})) {
      const refuse = (reason: string) => new InvalidTurnFileError(sessionId, variable, reason);
      if (!VARIABLE_NAME_PATTERN.test(variable)) {
        throw refuse("it is not a valid variable name (lowercase letters, digits and underscores, starting with a letter).");
      }
      if (turn.variables && Object.hasOwn(turn.variables, variable)) {
        throw refuse("the turn gives it in both 'files' and 'variables'; give it once.");
      }
      if (typeof file?.name !== "string" || !isPlainFileName(file.name)) {
        throw refuse(`'${String(file?.name)}' is not one plain file name (no '/', '\\', '.' or '..').`);
      }
      if (!(file.content instanceof Uint8Array)) throw refuse("its content is not bytes (a Uint8Array).");
    }
  };
  const placeTurnFiles = async (sessionId: string, turn: TurnInput): Promise<Record<string, unknown>> => {
    const seeded: Record<string, unknown> = {};
    for (const [variable, file] of Object.entries(turn.files ?? {})) {
      const placed = await sessionFiles.place(sessionId, file.name, file.content);
      if ("error" in placed) throw new InvalidTurnFileError(sessionId, variable, placed.error);
      seeded[variable] = placed.path;
    }
    return seeded;
  };

  const workflow: WorkflowSurface = {
    name: workflowName,
    machine,
    resolveTrigger: (trigger) => resolveTrigger(machine, trigger),
    decide: (sessionId, resolution) => decide(resumable, sessionId, resolution),
    reply: (sessionId, message) => reply(resumable, sessionId, message),
    deliver: (sessionId, delivery) => deliver(resumable, sessionId, delivery),
    resolveSession: (input) =>
      resolveSession(
        machine,
        {
          // The id *is* the address: one direct projection, no mapping step.
          findSession: (sessionId) => agentMembers.sessions.get(sessionId),
          mintSessionId: () => `session-${randomUUID()}`,
        },
        { ...(params.sessionPath ? { sessionPath: params.sessionPath } : {}), ...input },
        (message) => emit({ type: "warning", scope: "session", message }),
      ),
    send: async (sessionId, input, config) => {
      if ("decision" in input) return outcomeOf(await resume(resumable, sessionId, input, config), "decide");
      if ("delivery" in input) return outcomeOf(await resume(resumable, sessionId, input, config), "deliver");
      // A turn: the session's disposition decides whether it is a fresh turn, a
      // reply to a person's hold, or a delivery to a waiting park.
      const turn = input as TurnInput;
      checkTurnFiles(sessionId, turn);
      const hasFiles = Object.keys(turn.files ?? {}).length > 0;
      const resolved = await workflow.resolveSession({
        sessionId,
        ...(turn.trigger ? { trigger: turn.trigger } : {}),
        ...(turn.variables ? { variables: turn.variables } : {}),
        ...(turn.sessionPath ? { sessionPath: turn.sessionPath } : {}),
      });
      if (resolved.disposition === "reply") {
        if (hasFiles) {
          throw new InvalidTurnFileError(
            sessionId,
            Object.keys(turn.files!)[0]!,
            "the session is parked at a human state, which takes a reply only; decide it first.",
          );
        }
        return outcomeOf(await resume(resumable, sessionId, { message: turn.message }, config), "reply");
      }
      if (resolved.disposition === "resume") {
        // The person's message travels with the firing rather than being dropped.
        const seeds = { ...(turn.variables ?? {}), ...(await placeTurnFiles(sessionId, turn)) };
        const delivery = {
          trigger: turn.trigger ?? { id: DEFAULT_TRIGGER_ID },
          ...(Object.keys(seeds).length > 0 ? { variables: seeds } : {}),
          ...(turn.message?.trim() ? { message: turn.message } : {}),
        };
        return outcomeOf(await resume(resumable, sessionId, { delivery }, config), "deliver");
      }
      if (machine.disabled) throw new WorkflowDisabledError(workflowName);
      const message = (turn.message ?? "").trim();
      if (!message) throw new EmptyMessageError(sessionId);
      const trigger = { id: resolveTrigger(machine, turn.trigger).id };
      // Validated here, so a bad name is refused before anything runs.
      if (turn.variables) buildSeededVariables(turn.variables);
      const seeds = { ...(turn.variables ?? {}), ...(hasFiles ? await placeTurnFiles(sessionId, turn) : {}) };
      const turnConfig: RunnableConfig = mergeConfigs(AGENT_DEFAULT_CONFIG, config, {
        configurable: {
          thread_id: sessionId,
          // Seeded per turn, locked, through the per-invocation seed channel the
          // turn boundary reads — so they are this turn's opening variables, and
          // a trigger's `requires` is checked against them.
          ...(Object.keys(seeds).length > 0 ? { [SEED_VARIABLES_KEY]: seeds } : {}),
        },
      });
      // Where this turn begins, so the outcome's reply is what this turn said.
      const anchor = turnAnchorOf(await sessionMessages(composed.graph, sessionId));
      const result = await driver.invoke({ messages: [{ role: "user", content: message }], trigger }, turnConfig);
      return outcomeOf(settle(result, anchor, sessionId), "turn");
    },
  };

  return new ArchmaxAgent({
    graph: composed.graph,
    members: agentMembers,
    driver,
    workflow,
  });
}
