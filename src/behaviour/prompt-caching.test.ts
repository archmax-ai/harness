/**
 * Prompt caching of Claude behind an OpenAI-compatible endpoint: over chat completions the
 * runtime marks the static system block, the call's last message and the message that opened
 * the turn with Anthropic's `cache_control`, on the request only. A model on the Responses
 * API, a model that is not Claude, and a request a host's middleware already marked are sent
 * as they are. A native `ChatAnthropic` or `ChatBedrockConverse` is Deep Agents' to cache.
 */
import { createMiddleware, type AgentMiddleware } from "langchain";
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import { afterEach, describe, expect, it } from "vitest";
import { createAgent } from "../index.js";
import { createMemorySessionStore } from "../core/session-store.js";
import { assemble, cleanupWorkspaces, makeWorkspace, ScriptedModel, turn, type ModelCall, type ScriptedTurn } from "./support.js";

afterEach(cleanupWorkspaces);

const SPEC = {
  runtime: { engine: "archmax-harness", version: "3" },
  states: { start: { triggers: { manual: null }, instructions: "Keep notes." } },
};

/** A scripted model LangChain identifies as `ChatOpenAI`, serving `model`, on chat completions unless told. */
function openAiCompatible(model: string, turns: ScriptedTurn[], options: { useResponsesApi?: boolean } = {}) {
  class OpenAiCompatibleModel extends ScriptedModel {
    static lc_name(): string {
      return "ChatOpenAI";
    }
    readonly useResponsesApi = options.useResponsesApi ?? false;
  }
  return new OpenAiCompatibleModel(turns, { model });
}

const write = { tool: "write_file", args: { file_path: "scratchpad/notes.md", content: "order 42: shipped" } };
const read = { tool: "read_file", args: { file_path: "scratchpad/notes.md" } };

/** Where a call's markers are: `system:<block>` or `<message index>:<part>`. */
function markers(call: ModelCall): string[] {
  return call.parts.flatMap((message, at) =>
    message.parts.flatMap((part, i) =>
      part.cache_control === undefined ? [] : [message.type === "system" ? `system:${i}` : `${at}:${i}`],
    ),
  );
}

/** Two turns of a session, the second reading back what the first wrote. */
async function twoTurns(model: ScriptedModel, middleware?: AgentMiddleware[]) {
  model.enqueue(write, read, { reply: "Noted." }, read, { reply: "Order 42 shipped." });
  const { agent } = await assemble(makeWorkspace({ "workflows/w/workflow.yaml": SPEC }), {
    model,
    ...(middleware ? { params: { middleware } } : {}),
  });
  await turn(agent, "s1", "Note that order 42 shipped.");
  await turn(agent, "s1", "Where is order 42?");
  expect(model.calls).toHaveLength(5);
  return model.calls;
}

describe("Claude behind an OpenAI-compatible endpoint, over chat completions", () => {
  it("marks the static system block, the last message and the turn's opening message", async () => {
    const calls = await twoTurns(openAiCompatible("claude-sonnet-x", []));

    for (const call of calls) {
      const last = call.parts.length - 1;
      const opening = call.parts.map((message) => message.type).lastIndexOf("human");
      // The static block leads the system message; the volatile "Current state" block follows unmarked.
      expect(markers(call)).toContain("system:0");
      expect(call.parts[0]!.parts[1]?.cache_control).toBeUndefined();
      expect(markers(call).some((at) => at.startsWith(`${last}:`))).toBe(true);
      expect(markers(call).some((at) => at.startsWith(`${opening}:`))).toBe(true);
      // Within Anthropic's four: the markers never pile up from one call to the next.
      expect(markers(call).length).toBeLessThanOrEqual(3);
    }
  });

  it("sends every user and tool message as content blocks, so a marked message and an unmarked one match", async () => {
    const calls = await twoTurns(openAiCompatible("claude-sonnet-x", []));

    for (const call of calls) {
      for (const message of call.parts) {
        if (message.type === "human" || message.type === "tool") expect(message.asString).toBe(false);
      }
    }
  });
});

describe("a plain agent's calls", () => {
  // Deep Agents' own middleware runs inside the host's and adds its skills section after the
  // block the runtime marks; the last message's marker caches that section with the rest.
  it("mark the system message, which does not change between calls, once, and the last message", async () => {
    const model = openAiCompatible("claude-sonnet-x", [write, { reply: "Noted." }]);
    const agent = await createAgent({
      workflow: false,
      model: model as never,
      onEvent: () => {},
      workspace: { rootDir: makeWorkspace({ "AGENTS.md": "# Notes\n\nKeep notes." }), sessionStore: createMemorySessionStore() },
    });
    await agent.invoke({ messages: [{ role: "user", content: "Note that order 42 shipped." }] } as never, {
      configurable: { thread_id: "p1" },
    });

    expect(model.calls).toHaveLength(2);
    for (const call of model.calls) {
      expect(call.parts[0]!.type).toBe("system");
      expect(markers(call).filter((at) => at.startsWith("system:"))).toHaveLength(1);
      expect(markers(call).some((at) => at.startsWith(`${call.parts.length - 1}:`))).toBe(true);
    }
  });
});

describe("calls the runtime leaves unmarked", () => {
  it("sends a model that is not Claude every message unmarked, tool results as text", async () => {
    const calls = await twoTurns(openAiCompatible("gpt-6-luna", []));

    for (const call of calls) {
      expect(markers(call)).toEqual([]);
      for (const message of call.parts) if (message.type === "tool") expect(message.asString).toBe(true);
    }
  });

  it("sends Claude on the Responses API every message unmarked, tool results as text: LangChain would drop a marker there", async () => {
    const calls = await twoTurns(openAiCompatible("claude-sonnet-x", [], { useResponsesApi: true }));

    for (const call of calls) {
      expect(markers(call)).toEqual([]);
      // A text-only tool result (read_file's) goes as its text: the Responses API
      // converter would otherwise send the block list as a JSON string.
      for (const message of call.parts) if (message.type === "tool") expect(message.asString).toBe(true);
    }
  });

  it("leaves a request the host's middleware marked to the host's markers", async () => {
    const hostMarker = { type: "ephemeral", ttl: "1h" };
    const host = createMiddleware({
      name: "HostCache",
      wrapModelCall: (request, handler) => {
        const messages = request.messages.map((message: BaseMessage, i: number) =>
          i === request.messages.length - 1 && HumanMessage.isInstance(message) && typeof message.content === "string"
            ? new HumanMessage({ id: message.id, content: [{ type: "text", text: message.content, cache_control: hostMarker }] })
            : message,
        );
        return handler({ ...request, messages });
      },
    }) as unknown as AgentMiddleware;
    const calls = await twoTurns(openAiCompatible("claude-sonnet-x", []), [host]);

    // A turn's first call ends on the person's message, which the host marked: the runtime
    // adds nothing to it. Its later calls end on a tool result, the host marks none, and the
    // runtime marks them as usual.
    for (const call of [calls[0]!, calls[3]!]) {
      expect(markers(call)).toEqual([`${call.parts.length - 1}:0`]);
      expect(call.parts.at(-1)!.parts[0]!.cache_control).toEqual(hostMarker);
    }
    expect(markers(calls[1]!)).toContain("system:0");
  });
});
