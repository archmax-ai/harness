import { AIMessage, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatModel } from "../env.js";
import {
  CACHE_CONTROL,
  marksCallsOn,
  modelIdOf,
  withSystemCacheMarker,
  withThreadCacheMarkers,
} from "./prompt-cache.js";

/** A model stand-in identified the way LangChain identifies chat clients. */
function named(name: string, model: string, fields: Record<string, unknown> = {}) {
  return { getName: () => name, model, ...fields };
}

/** Where `messages` carry a marker: `<message index>:<block index>`. */
function markers(messages: readonly BaseMessage[]): string[] {
  return messages.flatMap((message, at) =>
    Array.isArray(message.content)
      ? message.content.flatMap((block, i) => ("cache_control" in (block as object) ? [`${at}:${i}`] : []))
      : [],
  );
}

describe("marksCallsOn", () => {
  it("marks Claude behind an OpenAI-compatible endpoint over chat completions, whatever the gateway calls it", () => {
    for (const id of ["claude-sonnet-x", "anthropic/claude-sonnet-4.6", "bedrock/eu.anthropic.claude-sonnet-5"]) {
      expect(marksCallsOn(named("ChatOpenAI", id))).toBe(true);
    }
    expect(marksCallsOn(named("AzureChatOpenAI", "claude-sonnet-x"))).toBe(true);
  });

  it("leaves Claude on the Responses API, where LangChain drops the marker", () => {
    expect(marksCallsOn(named("ChatOpenAI", "claude-sonnet-x", { useResponsesApi: true }))).toBe(false);
  });

  it("leaves a native client to Deep Agents' own caching, and a model that is not Claude alone", () => {
    expect(marksCallsOn(named("ChatAnthropic", "claude-sonnet-x"))).toBe(false);
    expect(marksCallsOn(named("ChatBedrockConverse", "eu.anthropic.claude-sonnet-5"))).toBe(false);
    expect(marksCallsOn(named("ChatOpenAI", "gpt-6-luna"))).toBe(false);
    expect(marksCallsOn(undefined)).toBe(false);
    expect(
      marksCallsOn({
        getName: () => {
          throw new Error("unnamed");
        },
      }),
    ).toBe(false);
  });

  it("reads the id where a client keeps it", () => {
    expect(modelIdOf({ model: "claude-a" })).toBe("claude-a");
    expect(modelIdOf({ modelName: "claude-b" })).toBe("claude-b");
    expect(modelIdOf({})).toBe("");
  });
});

describe("withSystemCacheMarker", () => {
  const blocks = [
    { type: "text", text: "static" },
    { type: "text", text: "volatile" },
  ];

  it("marks the first block under governance, where the volatile block follows the static one", () => {
    const marked = withSystemCacheMarker(new SystemMessage({ content: blocks }), "first");
    expect(marked?.content).toEqual([{ ...blocks[0], cache_control: CACHE_CONTROL }, blocks[1]]);
  });

  it("marks the last block of a plain agent's system message, and a string as one block", () => {
    expect(withSystemCacheMarker(new SystemMessage({ content: blocks }), "last")?.content).toEqual([
      blocks[0],
      { ...blocks[1], cache_control: CACHE_CONTROL },
    ]);
    expect(withSystemCacheMarker(new SystemMessage("all of it"), "last")?.content).toEqual([
      { type: "text", text: "all of it", cache_control: CACHE_CONTROL },
    ]);
  });

  it("marks nothing where there is nothing to mark, and leaves the request's message as it was", () => {
    expect(withSystemCacheMarker(undefined, "first")).toBeUndefined();
    expect(withSystemCacheMarker(new SystemMessage(""), "first")).toBeUndefined();
    const message = new SystemMessage({ content: blocks });
    withSystemCacheMarker(message, "first");
    expect(message.content).toEqual(blocks);
  });
});

describe("withThreadCacheMarkers", () => {
  const opening = new HumanMessage({ id: "h2", content: "Where is order 42?" });
  const earlier = [new HumanMessage({ id: "h1", content: "Note it." }), new AIMessage("Noted.")];

  it("marks the person's message once on a turn's first call", () => {
    const sent = withThreadCacheMarkers([...earlier, opening], [...earlier, opening]);
    expect(markers(sent)).toEqual(["2:0"]);
  });

  it("marks the call's last message and the turn's opening message on a later call, tool results as blocks", () => {
    const call = new AIMessage({ content: "", tool_calls: [{ id: "c1", name: "read_file", args: {} }] });
    const result = new ToolMessage({ tool_call_id: "c1", content: "order 42: shipped" });
    const messages = [...earlier, opening, call, result];
    const sent = withThreadCacheMarkers(messages, messages);

    expect(markers(sent)).toEqual(["2:0", "4:0"]);
    expect(sent[4]!.content).toEqual([{ type: "text", text: "order 42: shipped", cache_control: CACHE_CONTROL }]);
    // Copies only: the session keeps its messages as they were.
    expect(markers(messages)).toEqual([]);
    expect(result.content).toBe("order 42: shipped");
  });

  it("marks only the last message once the opening message was summarized away", () => {
    const messages = [new HumanMessage("summary"), new AIMessage("ok"), new HumanMessage({ id: "h3", content: "next" })];
    expect(markers(withThreadCacheMarkers(messages, [opening]))).toEqual(["2:0"]);
  });

  it("hands an empty request on as it is", () => {
    const none: BaseMessage[] = [];
    expect(withThreadCacheMarkers(none, [])).toBe(none);
  });
});

describe("the markers on the wire", () => {
  const bodies: Record<string, unknown>[] = [];
  const urls: string[] = [];

  // The endpoint refuses every request once it is recorded, so a call ends there; a 400 is
  // not retried, which keeps each call to one request.
  beforeEach(() => {
    bodies.length = 0;
    urls.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        urls.push(request.url);
        bodies.push((await request.json()) as Record<string, unknown>);
        return new Response(JSON.stringify({ error: { message: "recorded" } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function request(): BaseMessage[] {
    const system = withSystemCacheMarker(
      new SystemMessage({
        content: [
          { type: "text", text: "static" },
          { type: "text", text: "volatile" },
        ],
      }),
      "first",
    )!;
    const call = new AIMessage({ content: "", tool_calls: [{ id: "c1", name: "read_file", args: {} }] });
    const result = new ToolMessage({ tool_call_id: "c1", content: "order 42: shipped" });
    const opening = new HumanMessage({ id: "h1", content: "Where is order 42?" });
    const messages = [opening, call, result];
    return [system, ...withThreadCacheMarkers(messages, messages)];
  }

  function model(apiMode: "chat" | "responses") {
    return createChatModel({
      apiBaseUrl: "https://llm.example.com/v1",
      apiKey: "sk-test",
      model: "claude-sonnet-x",
      apiMode,
      streaming: false,
    });
  }

  it("reach the JSON over chat completions: on the static system block, the opening message and the tool result", async () => {
    await expect(model("chat").invoke(request())).rejects.toThrow();

    expect(urls).toEqual(["https://llm.example.com/v1/chat/completions"]);
    const messages = bodies[0]!.messages as Array<{ role: string; content: unknown }>;
    expect(messages[0]).toMatchObject({
      role: "system",
      content: [
        { type: "text", text: "static", cache_control: CACHE_CONTROL },
        { type: "text", text: "volatile" },
      ],
    });
    expect((messages[0]!.content as object[])[1]).not.toHaveProperty("cache_control");
    expect(messages[1]).toMatchObject({ role: "user", content: [{ cache_control: CACHE_CONTROL }] });
    expect(messages[3]).toMatchObject({ role: "tool", content: [{ text: "order 42: shipped", cache_control: CACHE_CONTROL }] });
  });

  // Why the runtime marks nothing on the Responses API: LangChain's converter drops the field
  // from every message, and sends a tool result of blocks as their JSON, which Claude would
  // read as the result. If this starts failing, an upgrade changed that, and the Responses API
  // may be marked too.
  it("would not reach the Responses API: LangChain drops them, and sends a marked tool result as JSON", async () => {
    await expect(model("responses").invoke(request())).rejects.toThrow();

    expect(urls).toEqual(["https://llm.example.com/v1/responses"]);
    const input = bodies[0]!.input as Array<{ type: string; content?: unknown; output?: unknown }>;
    const messages = input.filter((item) => item.type === "message");
    expect(JSON.stringify(messages)).not.toContain("cache_control");
    const output = input.find((item) => item.type === "function_call_output")!.output;
    expect(JSON.parse(String(output))).toEqual([{ type: "text", text: "order 42: shipped", cache_control: CACHE_CONTROL }]);
  });
});
