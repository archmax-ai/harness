/**
 * Prompt caching is not the runtime's: it writes no cache marker on any model, and
 * sends each message as the session keeps it. Claude behind an OpenAI-compatible
 * endpoint is cached by the endpoint (LiteLLM's `enable_anthropic_prompt_caching`),
 * which stands down when a request already carries markers.
 */
import { afterEach, describe, expect, it } from "vitest";
import { assemble, cleanupWorkspaces, makeWorkspace, ScriptedModel, turn, type ScriptedTurn } from "./support.js";

afterEach(cleanupWorkspaces);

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

describe("the runtime writes no cache marker", () => {
  it("sends Claude over an OpenAI-compatible endpoint every message unmarked, tool results as text", async () => {
    const model = openAiCompatible("claude-sonnet-x", []);
    model.enqueue(write, read, { reply: "Noted." }, read, { reply: "Order 42 shipped." });
    const { agent } = await assemble(makeWorkspace({ "workflows/w/workflow.yaml": SPEC }), { model });
    await turn(agent, "s1", "Note that order 42 shipped.");
    await turn(agent, "s1", "Where is order 42?");

    expect(model.calls).toHaveLength(5);
    for (const call of model.calls) {
      for (const message of call.parts) {
        expect(message.parts.every((part) => part.cache_control === undefined)).toBe(true);
        // A text-only tool result (read_file's) goes as its text: the Responses API
        // converter would otherwise send the block list as a JSON string.
        if (message.type === "tool") expect(message.asString).toBe(true);
      }
    }
  });
});
