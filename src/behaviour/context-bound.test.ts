/**
 * A workflow's context bound (`settings.context: { limit, keep }`): the two
 * numbers Deep Agents' own summarisation is given, and the stored conversation
 * that follows it — what a summary covers leaves the stored list when the
 * session next takes input.
 */
import { MemorySaver } from "@langchain/langgraph";
import { afterEach, describe, expect, it } from "vitest";
import { createMemorySessionStore } from "../index.js";
import { assemble, cleanupWorkspaces, SummarizingModel, workspaceWith } from "./support.js";

afterEach(cleanupWorkspaces);

const RUNTIME = { engine: "archmax-harness", version: "3" };

function spec(context?: { limit: number; keep: number }): Record<string, unknown> {
  return {
    runtime: RUNTIME,
    ...(context ? { settings: { context } } : {}),
    states: {
      inbox: {
        triggers: { manual: null, email: null },
        transitions: [{ to: "done", description: "Nothing is left to do." }],
      },
      done: {},
    },
  };
}

/** About 1,500 tokens as Deep Agents estimates them (four characters a token). */
const mail = (n: number): string => `mail ${n}: ${"lorem ipsum ".repeat(500)}`;

/** Send `count` turns of one long message each; the model answers `reply <n>`. */
async function converse(agent: { workflow: { send: (id: string, input: { message: string }) => Promise<unknown> } }, from: number, count: number) {
  const outcomes: Array<{ reply: string }> = [];
  for (let n = from; n < from + count; n++) {
    outcomes.push((await agent.workflow.send("s1", { message: mail(n) })) as { reply: string });
  }
  return outcomes;
}

describe("a declared context bound", () => {
  it("summarises once a call would pass the limit, whatever the model's own size", async () => {
    const model = new SummarizingModel([]);
    const { agent } = await assemble(workspaceWith(spec({ limit: 10_000, keep: 2_000 })), { model });

    // Eight long messages are some 12,000 tokens of conversation: past the limit, far under any default.
    await converse(agent, 1, 8);

    expect(model.summaries).toBeGreaterThan(0);
    // The call that followed the summary was shown it first, and not the oldest mail.
    const after = model.calls.findIndex((call) => call.humanTexts[0]?.includes("SUMMARY 1"));
    expect(after).toBeGreaterThan(0);
    expect(model.calls[after]!.humanTexts.some((text) => text.startsWith("mail 1:"))).toBe(false);
  });

  it("leaves the stored conversation whole during the turn that was summarised, and drops from the next", async () => {
    const model = new SummarizingModel([]);
    const { agent } = await assemble(workspaceWith(spec({ limit: 10_000, keep: 2_000 })), { model });

    // Turn by turn until the first summary: two stored messages a turn, none dropped yet.
    let turns = 0;
    while (model.summaries === 0) {
      turns += 1;
      await agent.workflow.send("s1", { message: mail(turns) });
      expect(turns).toBeLessThan(20);
    }
    expect(await agent.sessions.messageCount("s1")).toBe(turns * 2);
    expect((await agent.sessions.get("s1"))?.droppedMessages).toBeUndefined();

    // The next input drops what the summary covers.
    const next = (await agent.workflow.send("s1", { message: "short question" })) as { reply: string; messages: unknown[] };
    const dropped = (await agent.sessions.get("s1"))?.droppedMessages ?? 0;
    expect(dropped).toBeGreaterThan(0);
    expect(await agent.sessions.messageCount("s1")).toBe((turns + 1) * 2 - dropped);
    // The turn's reply is what the agent said in this turn, and only that.
    expect(next.reply).toBe("done");
    // The model is still shown the summary first.
    expect(model.calls.at(-1)!.humanTexts[0]).toContain("SUMMARY 1");
    expect(model.calls.at(-1)!.humanTexts.at(-1)).toBe("short question");
  });

  it("keeps counting across summaries, in another process too", async () => {
    const store = createMemorySessionStore();
    const root = workspaceWith(spec({ limit: 10_000, keep: 2_000 }));
    const model = new SummarizingModel([]);
    const first = await assemble(root, { store, model });
    await converse(first.agent, 1, 10);
    const firstDropped = (await first.agent.sessions.get("s1"))?.droppedMessages ?? 0;
    expect(firstDropped).toBeGreaterThan(0);

    const second = await assemble(root, { store, model });
    await converse(second.agent, 11, 12);

    const summary = await second.agent.sessions.get("s1");
    expect(model.summaries).toBeGreaterThan(1);
    expect(summary?.droppedMessages).toBeGreaterThan(firstDropped);
    // Every message is either stored or counted as dropped.
    expect((await second.agent.sessions.messageCount("s1")) + (summary?.droppedMessages ?? 0)).toBe(22 * 2);
    // The stored conversation stays near the bound: far fewer than the 44 messages sent and answered.
    expect(await second.agent.sessions.messageCount("s1")).toBeLessThan(20);
  });

  it("drops on a delivery into a park as on a new turn", async () => {
    const wait = { tool: "archmax_wait", args: { reason: "resting" } } as const;
    const model = new SummarizingModel([wait]);
    const { agent } = await assemble(workspaceWith(spec({ limit: 10_000, keep: 2_000 })), { model });
    await agent.workflow.send("s1", { message: mail(0) });

    // A session that only ever parks and is delivered to: no turn boundary is crossed again.
    let deliveries = 0;
    while (model.summaries === 0) {
      deliveries += 1;
      model.enqueue(wait);
      await agent.workflow.deliver("s1", { trigger: { id: "email" }, message: mail(deliveries) });
      expect(deliveries).toBeLessThan(20);
    }
    const stored = await agent.sessions.messageCount("s1");
    expect((await agent.sessions.get("s1"))?.droppedMessages).toBeUndefined();

    model.enqueue({ reply: "read it" });
    const outcome = await agent.workflow.deliver("s1", { trigger: { id: "email" }, message: "one more" });

    const dropped = (await agent.sessions.get("s1"))?.droppedMessages ?? 0;
    expect(dropped).toBeGreaterThan(0);
    // The arrival's note, the person's message and the reply were added to what was kept.
    expect(await agent.sessions.messageCount("s1")).toBe(stored - dropped + 4);
    expect(outcome).toMatchObject({ status: "completed", reply: "read it" });
    expect(model.calls.at(-1)!.humanTexts[0]).toContain("SUMMARY 1");
    expect(model.calls.at(-1)!.humanTexts.at(-1)).toBe("one more");
  });
});

describe("the stored conversation under whole message checkpoints", () => {
  it("is what the newest checkpoint carries, shortened by the drop", async () => {
    const checkpointer = new MemorySaver();
    const model = new SummarizingModel([]);
    const { agent } = await assemble(workspaceWith(spec({ limit: 10_000, keep: 2_000 })), {
      model,
      params: { checkpointer, messageCheckpoints: "whole" },
    });
    const stored = async (): Promise<number> => {
      const tuple = await checkpointer.getTuple({ configurable: { thread_id: "s1", checkpoint_ns: "" } });
      return (tuple?.checkpoint.channel_values?.messages as unknown[]).length;
    };
    let turns = 0;
    while (model.summaries === 0) await agent.workflow.send("s1", { message: mail(++turns) });
    expect(await stored()).toBe(turns * 2);

    await agent.workflow.send("s1", { message: "short question" });

    const dropped = (await agent.sessions.get("s1"))?.droppedMessages ?? 0;
    expect(dropped).toBeGreaterThan(0);
    expect(await stored()).toBe((turns + 1) * 2 - dropped);
    expect(await stored()).toBe(await agent.sessions.messageCount("s1"));
  });
});

describe("a workflow without a bound", () => {
  it("keeps every message and is summarised only at Deep Agents' own defaults", async () => {
    const model = new SummarizingModel([]);
    const { agent } = await assemble(workspaceWith(spec()), { model });

    await converse(agent, 1, 10);

    expect(model.summaries).toBe(0);
    expect(await agent.sessions.messageCount("s1")).toBe(20);
    expect((await agent.sessions.get("s1"))?.droppedMessages).toBeUndefined();
  });
});
