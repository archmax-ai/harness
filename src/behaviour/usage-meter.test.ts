/**
 * Every model call of a session's turn is reported. A state's own call is
 * accounted from the message it returns; a call made around it, whose answer is
 * no message of the session, is read where LangChain reports it and reported by
 * the model step that follows, flagged `auxiliary`. Deep Agents' summary of the
 * older conversation is the one every session can make.
 */
import { HumanMessage } from "@langchain/core/messages";
import { createMiddleware } from "langchain";
import { afterEach, describe, expect, it } from "vitest";
import { workflowToolName } from "../index.js";
import {
  AGENTS_MD,
  assemble,
  cleanupWorkspaces,
  eventsOf,
  makeWorkspace,
  ScriptedModel,
  SummarizingModel,
  workspaceWith,
} from "./support.js";

afterEach(cleanupWorkspaces);

const RUNTIME = { engine: "archmax-harness", version: "3" };

function spec(context?: { limit: number; keep: number }): Record<string, unknown> {
  return {
    runtime: RUNTIME,
    ...(context ? { settings: { context } } : {}),
    states: { inbox: { triggers: { manual: null } } },
  };
}

const BOUND = { limit: 10_000, keep: 2_000 };
const OWN = { input: 100, output: 10 };
const SUMMARY = { input: 9_000, output: 300 };

/** About 1,500 tokens as Deep Agents estimates them (four characters a token). */
const mail = (n: number): string => `mail ${n}: ${"lorem ipsum ".repeat(500)}`;

/** Send long messages, one turn each, until the model was asked for its first summary; the number of turns. */
async function converseUntilSummarised(
  agent: { workflow: { send: (id: string, input: { message: string }) => Promise<unknown> } },
  model: SummarizingModel,
): Promise<number> {
  let turns = 0;
  while (model.summaries === 0) {
    turns += 1;
    model.enqueue({ reply: `reply ${turns}`, usage: OWN });
    await agent.workflow.send("s1", { message: mail(turns) });
    expect(turns).toBeLessThan(20);
  }
  return turns;
}

describe("a summary of the older conversation", () => {
  it("is reported under the state it was made in, flagged, before the call it was made for", async () => {
    const model = new SummarizingModel([]);
    model.summaryUsage = SUMMARY;
    const { agent, events } = await assemble(workspaceWith(spec(BOUND)), { model });

    const turns = await converseUntilSummarised(agent, model);

    const usage = eventsOf(events, "model-usage");
    // One event a call: every turn's own call, and the one summary.
    expect(usage).toHaveLength(turns + 1);
    expect(usage.filter((event) => event.auxiliary)).toEqual([
      expect.objectContaining({ state: "inbox", inputTokens: 9_000, outputTokens: 300, auxiliary: true }),
    ]);
    // The summary was made for the last turn's call, and is reported ahead of it.
    expect(usage.at(-2)?.auxiliary).toBe(true);
    expect(usage.at(-1)).toMatchObject({ inputTokens: 100, outputTokens: 10 });
    expect(usage.at(-1)?.auxiliary).toBeUndefined();
  });

  it("is counted in the session's total and in the turn's outcome", async () => {
    const model = new SummarizingModel([]);
    model.summaryUsage = SUMMARY;
    const { agent } = await assemble(workspaceWith(spec(BOUND)), { model });

    const turns = await converseUntilSummarised(agent, model);

    expect((await agent.sessions.get("s1"))?.usage).toMatchObject({
      inputTokens: turns * 100 + 9_000,
      outputTokens: turns * 10 + 300,
    });
    model.enqueue({ reply: "one more", usage: OWN });
    const outcome = (await agent.workflow.send("s1", { message: "short" })) as { usage?: unknown };
    expect(outcome.usage).toMatchObject({ inputTokens: (turns + 1) * 100 + 9_000 });
  });

  it("is priced as the workflow's model when its answer names none", async () => {
    const model = new SummarizingModel([], { model: "house-model" });
    model.summaryUsage = { input: 1_000_000, output: 0 };
    const { agent, events } = await assemble(workspaceWith(spec(BOUND)), {
      model,
      params: { pricing: { "house-model": { input: 2, output: 8 } } },
    });

    await converseUntilSummarised(agent, model);

    const [summary] = eventsOf(events, "model-usage").filter((event) => event.auxiliary);
    expect(summary).toMatchObject({ model: "house-model" });
    expect(summary?.costUsd).toBeCloseTo(2, 6);
  });

  it("is reported when the turn ends, where the call it was made for failed", async () => {
    /** Fails the first call that follows a summary: the summary was paid for, the turn's own call never answered. */
    class FailsAfterSummary extends SummarizingModel {
      failed = false;
      override async _generate(...args: Parameters<SummarizingModel["_generate"]>) {
        if (this.summaries > 0 && !this.failed && args[0].length > 1) {
          this.failed = true;
          throw new Error("the endpoint failed");
        }
        return super._generate(...args);
      }
    }
    const model = new FailsAfterSummary([]);
    model.summaryUsage = SUMMARY;
    const { agent, events } = await assemble(workspaceWith(spec(BOUND)), { model });

    let turns = 0;
    let failure: unknown;
    while (!model.failed) {
      turns += 1;
      model.enqueue({ reply: `reply ${turns}`, usage: OWN });
      failure = await agent.workflow.send("s1", { message: mail(turns) }).catch((err: unknown) => err);
      expect(turns).toBeLessThan(20);
    }

    expect(String(failure)).toContain("the endpoint failed");
    const usage = eventsOf(events, "model-usage");
    // The failed turn's own call reported nothing; its summary is the last event.
    expect(usage).toHaveLength(turns);
    expect(usage.at(-1)).toMatchObject({ state: "inbox", inputTokens: 9_000, auxiliary: true });
    // The session goes on. The failed step committed no summary, so the next
    // turn asks for one again: one event a summary call, none reported twice.
    model.enqueue({ reply: "back", usage: OWN });
    await agent.workflow.send("s1", { message: "again" });
    expect(model.summaries).toBe(2);
    expect(eventsOf(events, "model-usage").filter((event) => event.auxiliary)).toHaveLength(2);
  });
});

describe("a model call a host's middleware makes of its own", () => {
  it("is reported, with the model its answer names", async () => {
    const side = new ScriptedModel([{ reply: "billing", usage: { input: 7, output: 3 }, reports: "side-model" }]);
    const classifier = createMiddleware({
      name: "HostClassifier",
      wrapModelCall: async (request, handler) => {
        await side.invoke([new HumanMessage("Which queue does this belong to?")]);
        return handler(request);
      },
    });
    const { agent, events } = await assemble(workspaceWith(spec()), {
      turns: [{ reply: "routed", usage: OWN }],
      params: { middleware: [classifier] },
    });

    const outcome = (await agent.workflow.send("s1", { message: "My invoice is wrong." })) as { usage?: unknown };

    expect(eventsOf(events, "model-usage")).toEqual([
      expect.objectContaining({ state: "inbox", inputTokens: 7, outputTokens: 3, model: "side-model", auxiliary: true }),
      expect.objectContaining({ state: "inbox", inputTokens: 100, outputTokens: 10 }),
    ]);
    expect(outcome.usage).toMatchObject({ inputTokens: 107, outputTokens: 13 });
  });
});

describe("a call the runtime accounts for itself", () => {
  it("is reported once: a state's own calls, with nothing summarised", async () => {
    const { agent, events } = await assemble(workspaceWith(spec(BOUND)), {
      turns: [
        { reply: "one", usage: OWN },
        { reply: "two", usage: OWN },
      ],
    });
    await agent.workflow.send("s1", { message: "first" });
    await agent.workflow.send("s1", { message: "second" });

    const usage = eventsOf(events, "model-usage");
    expect(usage).toHaveLength(2);
    expect(usage.some((event) => event.auxiliary)).toBe(false);
  });

  it("is reported once: a child session's calls, under the child", async () => {
    const CHILD_TOOL = workflowToolName("enrich");
    const root = makeWorkspace({
      "AGENTS.md": AGENTS_MD,
      "workflows/w/workflow.yaml": {
        runtime: RUNTIME,
        states: { start: { triggers: { manual: null }, tools: { allow: [CHILD_TOOL] } } },
      },
      "workflows/enrich/workflow.yaml": {
        runtime: RUNTIME,
        states: { work: { triggers: { manual: null } } },
      },
    });
    const { agent, events } = await assemble(root, {
      turns: [
        { tool: CHILD_TOOL, args: {}, usage: { input: 50, output: 5 } },
        { reply: "enriched", usage: { input: 20, output: 2 } },
        { reply: "done", usage: { input: 60, output: 6 } },
      ],
    });

    await agent.workflow.send("s1", { message: "go" });

    const usage = eventsOf(events, "model-usage");
    expect(usage.map((event) => [event.sessionId, event.inputTokens])).toEqual([
      ["s1", 50],
      ["s1~1", 20],
      ["s1", 60],
    ]);
    expect(usage.some((event) => event.auxiliary)).toBe(false);
  });
});
