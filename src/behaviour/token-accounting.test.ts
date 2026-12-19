/**
 * Token accounting over a tool loop, on the model client the harness builds itself: each
 * model call of a turn is one `model-usage` event, read from the usage its endpoint streamed,
 * priced on its own, and summed into the session's usage. The answers are streamed chat
 * completions in the shapes the gateways in front of Claude send, cached prefix included,
 * so what is asserted is what a host is charged for a real session, call by call.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createChatModel } from "../env.js";
import { toolsFromMap, type PricingTable } from "../index.js";
import { assemble, cleanupWorkspaces, eventsOf, workspaceWith } from "./support.js";

afterEach(() => {
  vi.restoreAllMocks();
  cleanupWorkspaces();
});

const BASE_URL = "https://gateway.test/v1";

/** USD per million tokens: Claude Sonnet's, its 5-minute cache write at 1.25× input. */
const PRICING: PricingTable = { default: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } };

/** One call's usage: its whole input, the shares of it read from and written to the cache, its output. */
interface CallUsage {
  input: number;
  read: number;
  write: number;
  output: number;
}

/** A tool loop on a warm cache: the first call writes the prefix, the next two read it. */
const LOOP: CallUsage[] = [
  { input: 12_000, read: 0, write: 11_000, output: 80 },
  { input: 12_500, read: 11_000, write: 400, output: 90 },
  { input: 13_000, read: 11_400, write: 0, output: 30 },
];

/** What a call costs at {@link PRICING}: its uncached input, its cache read and write, and its output. */
function costOf({ input, read, write, output }: CallUsage): number {
  return ((input - read - write) * 3 + read * 0.3 + write * 3.75 + output * 15) / 1_000_000;
}

type Gateway = "openai" | "openrouter" | "litellm" | "silent";

/** The usage object a gateway streams for one call: `prompt_tokens` always the whole input. */
function usageOf(gateway: Gateway, u: CallUsage): Record<string, unknown> {
  const counts = { prompt_tokens: u.input, completion_tokens: u.output, total_tokens: u.input + u.output };
  switch (gateway) {
    case "openai":
      return { ...counts, prompt_tokens_details: { cached_tokens: u.read } };
    case "openrouter":
      return { ...counts, prompt_tokens_details: { cached_tokens: u.read, cache_write_tokens: u.write } };
    case "litellm":
      return {
        ...counts,
        prompt_tokens_details: { cached_tokens: u.read, cache_creation_tokens: u.write },
        cache_read_input_tokens: u.read,
        cache_creation_input_tokens: u.write,
      };
    case "silent":
      return {};
  }
}

/** The streamed answer to call `index`: a `lookup` call, or the closing reply after the last. */
function answer(gateway: Gateway, index: number): Response {
  const head = { id: `c${index}`, object: "chat.completion.chunk", created: 0, model: "claude-sonnet-4-5" };
  const chunk = (body: object) => `data: ${JSON.stringify({ ...head, ...body })}\n\n`;
  const choice = (delta: object, finish: string | null = null) => ({ choices: [{ index: 0, delta, finish_reason: finish }] });
  const last = index === LOOP.length - 1;
  let sse = last
    ? chunk(choice({ role: "assistant", content: "Both found." })) + chunk(choice({}, "stop"))
    : chunk(
        choice({
          role: "assistant",
          tool_calls: [{ index: 0, id: `call_${index}`, type: "function", function: { name: "lookup", arguments: '{"q":"order"}' } }],
        }),
      ) + chunk(choice({}, "tool_calls"));
  if (gateway !== "silent") sse += chunk({ choices: [], usage: usageOf(gateway, LOOP[index]!) });
  return new Response(`${sse}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
}

/** One turn of a state that looks up twice and answers, against `gateway`'s streamed answers. */
async function loop(gateway: Gateway) {
  let calls = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (!String(url).startsWith(BASE_URL)) throw new Error(`offline: ${String(url)}`);
    return answer(gateway, calls++);
  });
  const model = createChatModel({ apiBaseUrl: BASE_URL, apiKey: "key", model: "claude-sonnet-4-5", apiMode: "chat" });
  const { agent, events } = await assemble(
    workspaceWith({
      runtime: { engine: "archmax-harness", version: "3" },
      states: { start: { triggers: { manual: null }, tools: { allow: ["lookup"] } } },
    }),
    {
      params: {
        model: model as never,
        pricing: PRICING,
        tools: toolsFromMap({
          lookup: { description: "Looks an order up.", inputSchema: { type: "object", properties: { q: { type: "string" } } }, handler: async () => "found" },
        }),
      },
    },
  );
  const outcome = await agent.workflow.send("s1", { message: "Look both up." });
  expect(calls).toBe(LOOP.length);
  return { agent, outcome, usage: eventsOf(events, "model-usage") };
}

describe("token accounting over a tool loop", () => {
  it.each<Gateway>(["openai", "openrouter", "litellm"])(
    "reports and prices each call once, as %s streams its usage",
    async (gateway) => {
      const { agent, usage } = await loop(gateway);

      // OpenAI reports no cache write; the gateways in front of Claude do, each under its own key.
      const writes = gateway === "openai" ? LOOP.map(() => 0) : LOOP.map((u) => u.write);
      const expected = LOOP.map((u, i) => ({ ...u, write: writes[i]! }));
      expect(usage).toHaveLength(LOOP.length);
      usage.forEach((event, i) => {
        const u = expected[i]!;
        expect(event).toMatchObject({
          state: "start",
          inputTokens: u.input,
          outputTokens: u.output,
          cacheReadTokens: u.read,
          cacheCreationTokens: u.write,
        });
        // Every input token is priced once: the uncached share at the input rate, the rest at a cache rate.
        expect(event.costUsd).toBeCloseTo(costOf(u), 9);
        expect(event.auxiliary).toBeUndefined();
      });

      const total = (await agent.sessions.get("s1"))?.usage;
      expect(total).toMatchObject({
        inputTokens: 37_500,
        outputTokens: 200,
        cacheReadTokens: 22_400,
        cacheCreationTokens: writes.reduce((a, b) => a + b, 0),
      });
      expect(total?.costUsd).toBeCloseTo(expected.map(costOf).reduce((a, b) => a + b, 0), 6);
    },
  );

  it("prices no call of an endpoint that streams no usage, rather than calling the calls free", async () => {
    const { agent, usage } = await loop("silent");

    // Each call is still reported, so a host can tell it happened, but with nothing to price.
    expect(usage).toHaveLength(LOOP.length);
    for (const event of usage) {
      expect(event).toMatchObject({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 });
      expect(event).not.toHaveProperty("costUsd");
    }
    expect((await agent.sessions.get("s1"))?.usage?.costUsd).toBeUndefined();
  });
});
