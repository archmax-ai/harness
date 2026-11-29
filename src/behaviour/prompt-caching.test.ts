/**
 * Prompt caching over a governed session's turns and tool steps.
 *
 * On Claude behind an OpenAI-compatible endpoint the runtime places the cache
 * breakpoints itself: the static system block, the call's last message and the
 * message that opened the turn. Each call then reads what the call before it sent,
 * the earlier turns included, and only the new messages are written. The markers
 * live on the request: the session's transcript keeps its messages unmarked.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { BaseMessage } from "@langchain/core/messages";
import { assemble, cleanupWorkspaces, makeWorkspace, ScriptedModel, turn, type ScriptedTurn } from "./support.js";

afterEach(cleanupWorkspaces);

const MARKER = { type: "ephemeral", ttl: "5m" };

const SPEC = {
  runtime: { engine: "archmax-harness", version: "3" },
  states: { start: { triggers: { manual: null }, instructions: "Keep notes." } },
};

/** A scripted model LangChain identifies as `ChatOpenAI`, serving `model`. */
function openAiCompatible(model: string, turns: ScriptedTurn[]) {
  class OpenAiCompatibleModel extends ScriptedModel {
    static lc_name(): string {
      return "ChatOpenAI";
    }
  }
  return new OpenAiCompatibleModel(turns, { model });
}

const write = { tool: "write_file", args: { file_path: "scratchpad/notes.md", content: "order 42: shipped" } };
const read = { tool: "read_file", args: { file_path: "scratchpad/notes.md" } };

/** Two turns: a write, a read and a reply; then a read and a reply. */
async function twoTurns(model: ScriptedModel, promptCache = { enabled: true, ttl: "5m" as const }) {
  model.enqueue(write, read, { reply: "Noted." }, read, { reply: "Order 42 shipped." });
  const { agent } = await assemble(makeWorkspace({ "workflows/w/workflow.yaml": SPEC }), {
    model,
    params: { promptCache },
  });
  await turn(agent, "s1", "Note that order 42 shipped.");
  const { messages } = await turn(agent, "s1", "Where is order 42?");
  return messages;
}

/** Per call, the `cache_control` on each message after the system message: `null` for none, per block. */
function messageMarkers(model: ScriptedModel) {
  return model.calls.map((call) =>
    call.parts
      .filter((message) => message.type !== "system")
      .map((message) => message.parts.map((part) => part.cache_control ?? null)),
  );
}

describe("prompt caching of the session's messages", () => {
  it("marks each call's last message and the turn's opening message on Claude over an OpenAI-compatible endpoint", async () => {
    const model = openAiCompatible("claude-sonnet-x", []);
    await twoTurns(model);

    // [human], [human, ai, tool], [human, ai, tool, ai, tool] for turn 1; turn 2 continues it.
    const m = MARKER;
    expect(messageMarkers(model)).toEqual([
      // Turn 1: the member's message is the call's last message, one marker.
      [[m]],
      [[m], [null], [m]],
      [[m], [null], [null], [null], [m]],
      // Turn 2: its opening message is marked on every call; turn 1's is no longer.
      [[null], [null], [null], [null], [null], [null], [m]],
      [[null], [null], [null], [null], [null], [null], [m], [null], [m]],
    ]);
    // With the static system block's marker, at most three breakpoints, within Anthropic's four.
    for (const call of model.calls) {
      const system = call.parts.find((message) => message.type === "system")!.parts;
      expect(system.map((block) => block.cache_control ?? null)).toEqual([m, null]);
    }
  });

  it("keeps the markers out of the session's transcript", async () => {
    const messages = await twoTurns(openAiCompatible("claude-sonnet-x", []));
    expect(messages.length).toBeGreaterThan(0);
    expect(JSON.stringify(messages)).not.toContain("cache_control");
    // The tool results are kept as the tools wrote them, not as the blocks they were sent as.
    const tool = (messages as BaseMessage[]).find((message) => message.getType() === "tool")!;
    expect(typeof tool.content).toBe("string");
  });

  it("marks no message for a model with no marker mechanism, or with caching off", async () => {
    const unmarked = (model: ScriptedModel) =>
      messageMarkers(model).every((call) => call.every((message) => message.every((marker) => marker === null)));

    const gpt = openAiCompatible("gpt-5", []);
    await twoTurns(gpt);
    expect(gpt.calls).toHaveLength(5);
    expect(unmarked(gpt)).toBe(true);

    const off = openAiCompatible("claude-sonnet-x", []);
    await twoTurns(off, { enabled: false, ttl: "5m" });
    expect(off.calls).toHaveLength(5);
    expect(unmarked(off)).toBe(true);
  });
});
