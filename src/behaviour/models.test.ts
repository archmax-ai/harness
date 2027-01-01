/**
 * The model a turn runs on: a workflow names one for every state
 * (`settings.model`), a state names its own, and each is resolved through the
 * assembly's factory seam. What is asserted here is which model actually
 * answered each turn — the parked state's for a reply, the child's own spec for
 * a sub-workflow — not merely which id was requested.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PricingTable } from "../core/usage.js";
import type { ModelFactory } from "../env.js";
import { createAgent, workflowToolName, type WorkflowLifecycleEvent } from "../index.js";
import type { ModelSelection } from "../machine/types.js";
import {
  advanceTo,
  assemble,
  AGENTS_MD,
  cleanupWorkspaces,
  eventsOf,
  makeWorkspace,
  ScriptedModel,
  turn,
  workspaceWith,
  type ScriptedTurn,
} from "./support.js";

afterEach(cleanupWorkspaces);

const RUNTIME = { engine: "archmax-harness", version: "3" };

/**
 * One scripted model per id the spec declares, built on demand. `""` is the
 * assembly default — the model a state with no declaration runs on.
 */
function modelBench(scripts: Record<string, ScriptedTurn[]> = {}) {
  const built = new Map<string, ScriptedModel>();
  const requested: string[] = [];
  const modelFor = (id: string): ScriptedModel => {
    let model = built.get(id);
    if (!model) {
      model = new ScriptedModel(scripts[id] ?? [], { fallbackReply: `answered by ${id || "default"}` });
      built.set(id, model);
    }
    return model;
  };
  return {
    requested,
    built,
    /** Which ids answered a call, in the order their first call came in. */
    answered: () => [...built].filter(([, model]) => model.calls.length > 0).map(([id]) => id),
    callsFor: (id: string) => built.get(id)?.calls.length ?? 0,
    modelFactory: ((role: string, _env: unknown, id?: string) => {
      if (role === "agent") requested.push(id ?? "");
      return modelFor(id ?? "") as never;
    }) as never,
  };
}

describe("a workflow that names the model its states run on", () => {
  /** triage (workflow model) → draft (its own model) → done. */
  const SPEC = {
    runtime: RUNTIME,
    settings: { model: "small-model" },
    states: {
      triage: {
        triggers: { manual: null },
        transitions: [{ to: "draft", description: "hand the case to drafting" }],
      },
      draft: {
        model: "large-model",
        transitions: [{ to: "done", description: "finish" }],
      },
      done: {},
    },
  };

  it("runs each state's turns on the id in force, and builds one model per id", async () => {
    const bench = modelBench({
      "small-model": [advanceTo("draft", "triage is done")],
      "large-model": [advanceTo("done", "the draft is ready")],
    });
    const { agent } = await assemble(workspaceWith(SPEC), { modelFactory: bench.modelFactory });

    await turn(agent, "s1", "please handle this");

    // The workflow's own model answered `triage`, the state's answered `draft`,
    // and the assembly default was never asked to answer anything.
    expect(bench.answered()).toEqual(["small-model", "large-model"]);
    expect(bench.callsFor("")).toBe(0);
    // Each id is built once, however many calls run on it.
    expect(bench.requested.filter((id) => id === "large-model")).toHaveLength(1);
  });

  it("leaves a state that declares nothing on the assembly's own model", async () => {
    const bench = modelBench({ "": [advanceTo("draft", "triage is done")] });
    const { agent } = await assemble(
      workspaceWith({
        runtime: RUNTIME,
        states: {
          triage: {
            triggers: { manual: null },
            transitions: [{ to: "draft", description: "hand over" }],
          },
          draft: { transitions: [{ to: "done", description: "finish" }] },
          done: {},
        },
      }),
      { modelFactory: bench.modelFactory },
    );

    await turn(agent, "s1", "please handle this");

    expect(bench.answered()).toEqual([""]);
  });

  it("answers a parked session's reply on the parked state's model", async () => {
    const bench = modelBench({
      "small-model": [advanceTo("review", "ready for a person")],
    });
    const { agent } = await assemble(
      workspaceWith({
        runtime: RUNTIME,
        settings: { model: "small-model" },
        states: {
          work: {
            triggers: { manual: null },
            transitions: [{ to: "review", description: "hand the draft to a reviewer" }],
          },
          review: {
            type: "human",
            model: "large-model",
            title: "Review the draft",
            transitions: [{ to: "done", type: "approve", description: "the draft is fine" }],
          },
          done: {},
        },
      }),
      { modelFactory: bench.modelFactory },
    );

    await turn(agent, "s1", "please draft this");
    const before = bench.callsFor("large-model");
    await agent.workflow.reply("s1", "what is the deadline?");

    // The handoff message is a reply-only turn made in the state the session is
    // parked at, so it runs on that state's model, not the workflow's.
    expect(bench.callsFor("large-model")).toBe(before + 1);
  });
});

describe("a delegated workflow", () => {
  const CHILD_TOOL = workflowToolName("enrich");

  it("runs on the ids its own spec declares, inheriting none from its caller", async () => {
    const root = makeWorkspace({
      "AGENTS.md": AGENTS_MD,
      "workflows/w/workflow.yaml": {
        runtime: RUNTIME,
        settings: { model: "parent-model" },
        states: {
          start: { triggers: { manual: null }, tools: { allow: [CHILD_TOOL] }, transitions: [{ to: "done", description: "Test edge to done." }] },
          done: {},
        },
      },
      // The child declares nothing, so its turns run on the assembly default —
      // the caller's `settings.model` is the caller's alone.
      "workflows/enrich/workflow.yaml": {
        runtime: RUNTIME,
        states: { work: { triggers: { manual: null } } },
      },
    });

    const bench = modelBench({
      "parent-model": [{ tool: CHILD_TOOL, args: { prompt: "enrich this" } }],
      "": [],
    });
    const { agent } = await assemble(root, { modelFactory: bench.modelFactory });

    await turn(agent, "s1", "please handle this");

    expect(bench.callsFor("parent-model")).toBeGreaterThan(0);
    // The child answered on the default model, never on the parent's.
    expect(bench.callsFor("")).toBeGreaterThan(0);
  });
});

describe("a workflow that names its model's connection", () => {
  const declared = { id: "large-model", connection: "reviews", reasoningEffort: "high" };
  const PRICES: Record<string, PricingTable> = {
    "": { default: { input: 1 } },
    reviews: { default: { input: 5 } },
    drafts: { default: { input: 2 } },
  };
  /** triage (workflow model) → draft (the same id elsewhere) → judge (a grader) → done. */
  const SPEC = {
    runtime: RUNTIME,
    settings: { model: declared },
    states: {
      triage: { triggers: { manual: null }, transitions: [{ to: "draft", description: "hand over" }] },
      draft: {
        model: { id: "large-model", connection: "drafts" },
        transitions: [{ to: "judge", description: "the draft is ready" }],
      },
      judge: {
        type: "grader",
        instructions: "Advance to done when the draft is ready.",
        transitions: [{ to: "done", description: "it is ready" }],
      },
      done: { model: "small-model" },
    },
  };

  /** A scripted model per role and declaration, each call reporting a million input tokens. */
  function factory() {
    const usage = { input: 1_000_000, output: 0 };
    const script: Record<string, ScriptedTurn[]> = {
      "agent:large-model@reviews": [{ ...advanceTo("draft", "triaged"), usage }],
      "agent:large-model@drafts": [{ ...advanceTo("judge", "drafted"), usage }],
      "grader:large-model@reviews": [{ ...advanceTo("done", "ready"), usage }],
      "agent:small-model@": [{ reply: "Done.", usage }],
    };
    const asked: { role: string; requested?: string; declared?: ModelSelection }[] = [];
    const modelFactory: ModelFactory = (role, _env, requested, selection) => {
      asked.push({ role, ...(requested ? { requested } : {}), ...(selection ? { declared: selection } : {}) });
      const key = `${role}:${selection?.id ?? ""}@${selection?.connection ?? ""}`;
      return new ScriptedModel(script[key] ?? [], { model: selection?.id ?? "default" }) as never;
    };
    return { asked, modelFactory };
  }

  it("hands the factory each declaration whole, and builds one model per declaration and role", async () => {
    const { asked, modelFactory } = factory();
    const { agent, events } = await assemble(workspaceWith(SPEC), { modelFactory });
    await turn(agent, "s1", "please handle this");

    expect(asked).toEqual([
      { role: "agent" },
      { role: "agent", requested: "large-model", declared },
      { role: "agent", requested: "large-model", declared: { id: "large-model", connection: "drafts" } },
      { role: "grader", requested: "large-model", declared },
      { role: "agent", requested: "small-model", declared: { id: "small-model" } },
    ]);
    expect(eventsOf(events, "warning").filter(({ message }) => /model/.test(message))).toEqual([]);
  });

  it("prices and attributes each call by the connection its state declares", async () => {
    const { modelFactory } = factory();
    const { agent, events } = await assemble(workspaceWith(SPEC), {
      modelFactory,
      params: { pricing: (model) => PRICES[model?.connection ?? ""] },
    });
    await turn(agent, "s1", "please handle this");

    const calls = eventsOf(events, "model-usage");
    expect(calls.map(({ state, model, connection, costUsd }) => ({ state, model, connection, costUsd }))).toEqual([
      { state: "triage", model: "large-model", connection: "reviews", costUsd: 5 },
      { state: "draft", model: "large-model", connection: "drafts", costUsd: 2 },
      { state: "judge", model: "large-model", connection: "reviews", costUsd: 5 },
      { state: "done", model: "small-model", connection: undefined, costUsd: 1 },
    ]);
    expect((await agent.sessions.get("s1"))?.usage?.costUsd).toBeCloseTo(13, 6);
  });

  it("says so once when nothing can resolve the connection, and runs the id on the one endpoint", async () => {
    vi.stubEnv("ARCHMAX_API_BASE_URL", "https://example.test/v1");
    vi.stubEnv("ARCHMAX_API_KEY", "key");
    vi.stubEnv("ARCHMAX_MODEL", "env-model");
    try {
      const events: WorkflowLifecycleEvent[] = [];
      await createAgent({
        workflow: "w",
        workspace: { rootDir: workspaceWith(SPEC) },
        onEvent: (event) => events.push(event),
      });
      const named = events.filter((event) => event.type === "warning" && event.message.includes("model connection"));
      expect(named).toHaveLength(1);
      expect(named[0]).toMatchObject({
        message: expect.stringContaining("settings.model ('reviews'), states.draft.model ('drafts')"),
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
