import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { createChatModel } from "../env.js";
import {
  cacheControl,
  compatCacheMarker,
  createProviderCacheMiddleware,
  DEFAULT_CACHE_TTL,
  isCacheTtl,
  modelIdOf,
  resolveCacheStrategy,
  resolvePromptCacheConfig,
  threadCacheMiddleware,
  withThreadCacheMarkers,
  type CacheControlMarker,
} from "./prompt-cache.js";

/** A model stand-in identified the way LangChain identifies chat clients. */
function fakeModel(name: string, model?: string, defaults?: Record<string, unknown>) {
  return {
    getName: () => name,
    ...(model ? { model } : {}),
    ...(defaults ? { _defaultConfig: defaults } : {}),
  };
}

describe("resolveCacheStrategy", () => {
  it("routes a native Anthropic client to LangChain's provider middleware", () => {
    expect(resolveCacheStrategy(fakeModel("ChatAnthropic", "claude-sonnet-4-5"), true)).toBe(
      "anthropic-native",
    );
    expect(
      resolveCacheStrategy(
        fakeModel("ConfigurableModel", undefined, { modelProvider: "anthropic" }),
        true,
      ),
    ).toBe("anthropic-native");
  });

  it("routes Bedrock Converse Claude/Nova to the Bedrock middleware", () => {
    expect(
      resolveCacheStrategy(
        fakeModel("ChatBedrockConverse", "anthropic.claude-haiku-4-5-20251001-v1:0"),
        true,
      ),
    ).toBe("bedrock-native");
    expect(resolveCacheStrategy(fakeModel("ChatBedrockConverse", "amazon.nova-pro-v1:0"), true)).toBe(
      "bedrock-native",
    );
  });

  it("reports an uncacheable Bedrock model family as unsupported", () => {
    expect(resolveCacheStrategy(fakeModel("ChatBedrockConverse", "meta.llama3-70b"), true)).toBe(
      "unsupported",
    );
  });

  it("marks Claude over an OpenAI-compatible endpoint explicitly (no LangChain built-in)", () => {
    expect(
      resolveCacheStrategy(fakeModel("ChatOpenAI", "anthropic/claude-sonnet-4.6"), true),
    ).toBe("anthropic-compat");
  });

  it("is a no-op for other providers and when disabled", () => {
    expect(resolveCacheStrategy(fakeModel("ChatOpenAI", "gpt-5"), true)).toBe("unsupported");
    expect(resolveCacheStrategy(fakeModel("ChatAnthropic", "claude"), false)).toBe("off");
    expect(resolveCacheStrategy(undefined, true)).toBe("off");
  });

  it("reads the model id from whichever field the client exposes", () => {
    expect(modelIdOf(fakeModel("ChatOpenAI", "gpt-5"))).toBe("gpt-5");
    expect(modelIdOf({ modelName: "claude-3" })).toBe("claude-3");
    expect(modelIdOf({ _defaultConfig: { model: "claude-4" } })).toBe("claude-4");
    expect(modelIdOf({})).toBe("");
  });
});

describe("createProviderCacheMiddleware", () => {
  it("supplies LangChain's middleware for the native strategies", () => {
    expect(createProviderCacheMiddleware("anthropic-native", "5m")?.name).toBe(
      "PromptCachingMiddleware",
    );
    expect(createProviderCacheMiddleware("bedrock-native", "1h")?.name).toBe(
      "BedrockPromptCachingMiddleware",
    );
  });

  it("supplies none where the harness marks blocks itself or caching is inactive", () => {
    expect(createProviderCacheMiddleware("anthropic-compat", "5m")).toBeNull();
    expect(createProviderCacheMiddleware("off", "5m")).toBeNull();
    expect(createProviderCacheMiddleware("unsupported", "5m")).toBeNull();
  });
});

describe("resolvePromptCacheConfig", () => {
  it("is enabled with the short lifetime by default", () => {
    expect(resolvePromptCacheConfig({})).toEqual({ enabled: true, ttl: DEFAULT_CACHE_TTL });
  });

  it("prefers the host option, then the spec, then the environment", () => {
    expect(
      resolvePromptCacheConfig({
        option: { enabled: false },
        spec: { enabled: true },
        env: { enabled: true },
      }).enabled,
    ).toBe(false);
    expect(resolvePromptCacheConfig({ spec: { enabled: false }, env: { enabled: true } }).enabled).toBe(
      false,
    );
    expect(resolvePromptCacheConfig({ env: { enabled: false } }).enabled).toBe(false);
    expect(resolvePromptCacheConfig({ option: { ttl: "1h" }, spec: { ttl: "5m" } }).ttl).toBe("1h");
  });

  it("falls back to the default lifetime rather than failing on a bad value", () => {
    expect(resolvePromptCacheConfig({ option: { ttl: "3 weeks" } }).ttl).toBe(DEFAULT_CACHE_TTL);
    expect(isCacheTtl("3 weeks")).toBe(false);
    expect(isCacheTtl("1h")).toBe(true);
  });

});

describe("cache markers", () => {
  it("builds an ephemeral marker with the requested lifetime", () => {
    expect(cacheControl("1h")).toEqual({ type: "ephemeral", ttl: "1h" });
  });
});

describe("compatCacheMarker", () => {
  it("marks only Claude behind an OpenAI-compatible endpoint", () => {
    expect(compatCacheMarker("anthropic-compat", "1h")).toEqual({ type: "ephemeral", ttl: "1h" });
    for (const strategy of ["anthropic-native", "bedrock-native", "unsupported", "off"] as const) {
      expect(compatCacheMarker(strategy, "5m")).toBeUndefined();
    }
  });
});

const MARKER: CacheControlMarker = { type: "ephemeral", ttl: "5m" };

/** A two-turn session: an earlier turn, then a turn opened by `opening` and two tool steps. */
function session() {
  const earlier = new HumanMessage({ content: "Where is order 42?", id: "h1" });
  const earlierReply = new AIMessage({ content: "It shipped on Monday.", id: "a1" });
  const opening = new HumanMessage({ content: "And order 43?", id: "h2" });
  const call1 = new AIMessage({
    content: "",
    id: "a2",
    tool_calls: [{ id: "c1", name: "read_file", args: { file_path: "orders.txt" }, type: "tool_call" }],
  });
  const result1 = new ToolMessage({ content: "43: shipped Tuesday", tool_call_id: "c1", name: "read_file", id: "t1" });
  const call2 = new AIMessage({
    content: "",
    id: "a3",
    tool_calls: [{ id: "c2", name: "read_file", args: { file_path: "returns.txt" }, type: "tool_call" }],
  });
  const result2 = new ToolMessage({ content: "no returns", tool_call_id: "c2", name: "read_file", id: "t2" });
  return { earlier, earlierReply, opening, call1, result1, call2, result2 };
}

/** The `cache_control` of each message's blocks, `null` for a block without one; a string stays a string. */
function markers(messages: readonly BaseMessage[]) {
  return messages.map((message) =>
    Array.isArray(message.content)
      ? (message.content as Array<{ cache_control?: unknown }>).map((block) => block.cache_control ?? null)
      : "string",
  );
}

describe("withThreadCacheMarkers", () => {
  it("marks the member's message once on a turn's first call", () => {
    const { earlier, earlierReply, opening } = session();
    const kept = [earlier, earlierReply, opening];
    expect(markers(withThreadCacheMarkers(kept, kept, MARKER))).toEqual([[null], "string", [MARKER]]);
  });

  it("marks the call's last message and the turn's opening message on a later call", () => {
    const { earlier, earlierReply, opening, call1, result1, call2, result2 } = session();
    const kept = [earlier, earlierReply, opening, call1, result1, call2, result2];
    const sent = withThreadCacheMarkers(kept, kept, MARKER);
    // Every user and tool message is sent as blocks, so a message is sent the same way
    // whether a call marks it or not; an assistant message is sent as it is.
    expect(markers(sent)).toEqual([[null], "string", [MARKER], "string", [null], "string", [MARKER]]);
    // A tool result's text is unchanged, and each copy keeps its class, id and fields.
    expect(sent[6]!.content).toEqual([{ type: "text", text: "no returns", cache_control: MARKER }]);
    expect(ToolMessage.isInstance(sent[6])).toBe(true);
    expect(sent[6]!.id).toBe("t2");
    expect((sent[6] as ToolMessage).tool_call_id).toBe("c2");
    expect(sent[3]).toBe(call1);
  });

  it("marks the image_url block that ends an image reads' message, and still finds the opening message", () => {
    const { opening, call1, result1 } = session();
    const kept = [opening, call1, result1];
    // The image reads add a human message of their own after the tool results, in the request only.
    const images = new HumanMessage({
      content: [
        { type: "text", text: "Image 'plan.png':" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
      ],
    });
    const sent = withThreadCacheMarkers([...kept, images], kept, MARKER);
    expect(markers(sent)).toEqual([[MARKER], "string", [null], [null, MARKER]]);
  });

  it("puts the marker on the last block that carries one to the provider, and on none when no block does", () => {
    const { opening } = session();
    // LangChain's standard data blocks are rebuilt by ChatOpenAI, which drops a marker on them.
    const standard = new HumanMessage({
      content: [
        { type: "text", text: "Look at this." },
        { type: "image", source_type: "base64", mime_type: "image/png", data: "AAAA" },
      ] as never,
      id: "h9",
    });
    expect(markers(withThreadCacheMarkers([opening, standard], [opening, standard], MARKER))).toEqual([
      [null],
      [MARKER, null],
    ]);
    const empty = new HumanMessage({ content: "", id: "h8" });
    expect(markers(withThreadCacheMarkers([empty], [empty], MARKER))).toEqual(["string"]);
  });

  it("marks only the last message when the opening message was summarized away", () => {
    const { earlier, opening, call1, result1 } = session();
    const summary = new HumanMessage({ content: "Summary of the conversation so far.", id: "s1" });
    // The session keeps the opening message; the request carries a summary in its place.
    const sent = withThreadCacheMarkers([summary, call1, result1], [earlier, opening, call1, result1], MARKER);
    expect(markers(sent)).toEqual([[null], "string", [MARKER]]);
  });

  it("never changes the request's messages, and hands back the same array when nothing changes", () => {
    const { earlier, earlierReply, opening, call1, result1 } = session();
    const kept = [earlier, earlierReply, opening, call1, result1];
    const before = JSON.stringify(kept);
    withThreadCacheMarkers(kept, kept, MARKER);
    expect(JSON.stringify(kept)).toBe(before);
    expect(kept.map((message) => message.content)).toEqual([
      "Where is order 42?",
      "It shipped on Monday.",
      "And order 43?",
      "",
      "43: shipped Tuesday",
    ]);
    const none: BaseMessage[] = [];
    expect(withThreadCacheMarkers(none, none, MARKER)).toBe(none);
    const reply = [new AIMessage({ content: "", id: "a9" })];
    expect(withThreadCacheMarkers(reply, [], MARKER)).toBe(reply);
  });
});

describe("threadCacheMiddleware", () => {
  type Hook = { wrapModelCall: (request: unknown, handler: (request: unknown) => unknown) => Promise<unknown> };

  async function handled(marker: CacheControlMarker | undefined, request: Record<string, unknown>) {
    const handler = vi.fn(async (_request: unknown) => new AIMessage("done"));
    await (threadCacheMiddleware(() => marker) as unknown as Hook).wrapModelCall(request, handler);
    return handler.mock.calls[0]![0] as Record<string, unknown>;
  }

  it("hands the model the request with the thread marked, and leaves the session's messages unmarked", async () => {
    const { opening, call1, result1 } = session();
    const kept = [opening, call1, result1];
    const request = { messages: kept, state: { messages: kept }, systemMessage: new SystemMessage("persona") };
    const seen = await handled(MARKER, request);
    expect(markers(seen.messages as BaseMessage[])).toEqual([[MARKER], "string", [MARKER]]);
    expect(seen.systemMessage).toBe(request.systemMessage);
    expect(seen.state).toBe(request.state);
    expect(markers(kept)).toEqual(["string", "string", "string"]);
  });

  it("passes a call it gives no marker through unchanged", async () => {
    const { opening } = session();
    const request = { messages: [opening], state: { messages: [opening] } };
    expect(await handled(undefined, request)).toBe(request);
  });
});

describe("the thread's markers on the wire, through the SDK's ChatOpenAI", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** The chat completions bodies the model sends; the endpoint refuses each, ending the call. */
  function captureBodies(): Array<{ messages: Array<Record<string, unknown>> }> {
    const bodies: Array<{ messages: Array<Record<string, unknown>> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        bodies.push((await new Request(input, init).json()) as { messages: Array<Record<string, unknown>> });
        return new Response(JSON.stringify({ error: { message: "recorded" } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    return bodies;
  }

  /** A body's messages with every marker taken out. */
  const unmarked = (messages: Array<Record<string, unknown>>) =>
    JSON.stringify(messages, (key, value: unknown) => (key === "cache_control" ? undefined : value));

  it("reach the JSON on the opening user message and the last tool result, and leave the prefix byte-identical", async () => {
    const bodies = captureBodies();
    const model = createChatModel({ apiBaseUrl: "https://llm.example.com/v1", apiKey: "sk-test", model: "claude-sonnet-x" });
    const system = new SystemMessage({
      content: [
        { type: "text", text: "static", cache_control: MARKER },
        { type: "text", text: "volatile" },
      ] as never,
    });
    const { earlier, earlierReply, opening, call1, result1, call2, result2 } = session();
    const send = async (kept: BaseMessage[]) => {
      await model.invoke([system, ...withThreadCacheMarkers(kept, kept, MARKER)], { maxRetries: 0 } as never).catch(() => undefined);
    };
    await send([earlier, earlierReply, opening, call1, result1]);
    await send([earlier, earlierReply, opening, call1, result1, call2, result2]);

    expect(bodies).toHaveLength(2);
    const [second, third] = bodies.map((body) => body.messages);
    expect(second![0]).toEqual({
      role: "system",
      content: [
        { type: "text", text: "static", cache_control: MARKER },
        { type: "text", text: "volatile" },
      ],
    });
    expect(second![3]).toEqual({ role: "user", content: [{ type: "text", text: "And order 43?", cache_control: MARKER }] });
    expect(second![5]).toMatchObject({
      role: "tool",
      tool_call_id: "c1",
      content: [{ type: "text", text: "43: shipped Tuesday", cache_control: MARKER }],
    });
    expect(third![7]).toMatchObject({
      role: "tool",
      tool_call_id: "c2",
      content: [{ type: "text", text: "no returns", cache_control: MARKER }],
    });
    // The earlier user message and the earlier tool result carry none.
    expect(JSON.stringify(second![1])).not.toContain("cache_control");
    expect(JSON.stringify(third![5])).not.toContain("cache_control");
    // Everything the previous call sent is sent again unchanged, so the next call reads it from the cache.
    expect(unmarked(third!.slice(0, second!.length))).toBe(unmarked(second!));
  });
});
