/**
 * The live suite: real models behind a real endpoint, skipped unless
 * `ARCHMAX_LIVE_MODELS` names some. Each model runs the fixture workflow (a tool
 * loop, a state change, a park and a reply) once per API mode and streaming
 * setting, through `createAgent`'s own env-built model. A recording `fetch`
 * keeps every request and response: on the Responses API each later request
 * must carry every earlier reasoning item byte for byte, because a dropped item
 * is accepted silently. Once per model, the `live-map` fixture checks that the
 * workflow map (`settings.wholeGraph`) lets the agent name a state two edges
 * ahead before it moves. How to run it: `CONTRIBUTING.md`.
 */
import { resolve } from "node:path";
import { tool } from "@langchain/core/tools";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createAgent } from "../assembly/index.js";
import type { WorkflowLifecycleEvent } from "../core/events.js";
import { createMemorySessionStore } from "../core/session-store.js";
import { API_MODES, loadDotenv, PACKAGE_ROOT, type ApiMode } from "../env.js";

loadDotenv(PACKAGE_ROOT);

const FIXTURE = resolve(import.meta.dirname, "fixture");
const list = (raw: string | undefined) =>
  (raw ?? "").split(",").map((item) => item.trim()).filter(Boolean);
const MODELS = list(process.env.ARCHMAX_LIVE_MODELS);
const MODES = list(process.env.ARCHMAX_LIVE_API_MODES ?? API_MODES.join(",")) as ApiMode[];
const TIMEOUT_MS = 300_000;

interface Exchange {
  url: string;
  status: number;
  /** The request body as sent. */
  body: string;
  /** The response's output items (Responses API), once `settled`. */
  output: Array<Record<string, unknown>>;
  settled: Promise<void>;
}

/** The output items of a Responses API answer: its JSON's `output`, or a stream's `response.completed`. */
function outputItems(text: string): Array<Record<string, unknown>> {
  if (text.trimStart().startsWith("{")) return (JSON.parse(text) as { output?: [] }).output ?? [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    const event = JSON.parse(line.slice(6)) as { type?: string; response?: { output?: [] } };
    if (event.type === "response.completed") return event.response?.output ?? [];
  }
  return [];
}

/** `fetch`, keeping each JSON request and what came back. The OpenAI client reads the global when it is built. */
function recordingFetch(log: Exchange[]): typeof fetch {
  const real = globalThis.fetch;
  return async (input, init) => {
    const response = await real(input, init);
    if (typeof init?.body !== "string") return response;
    const url = input instanceof Request ? input.url : String(input);
    const exchange: Exchange = { url, status: response.status, body: init.body, output: [], settled: Promise.resolve() };
    exchange.settled = response
      .clone()
      .text()
      .then((text) => {
        if (url.endsWith("/responses")) exchange.output = outputItems(text);
      });
    log.push(exchange);
    return response;
  };
}

const lookupOrder = tool(
  ({ id }: { id: string }) =>
    JSON.stringify(id === "ORD-1" ? { id, items: 3, total: 120 } : { id, items: 1, total: 45 }),
  {
    name: "lookup_order",
    description: "Look an order up by its id, such as ORD-1.",
    schema: z.object({ id: z.string() }),
  },
);

/** Each model's `model-usage` events, from every run, for the cache check. */
const usage = new Map<string, Array<Extract<WorkflowLifecycleEvent, { type: "model-usage" }>>>();

describe.skipIf(MODELS.length === 0)("live models", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  for (const model of MODELS) {
    for (const mode of MODES) {
      for (const streaming of [true, false]) {
        const name = `${model} · ${mode} · ${streaming ? "streamed" : "not streamed"}`;
        it(
          `${name}: a tool loop, a state change, a park and a reply`,
          async () => {
            vi.stubEnv("ARCHMAX_MODEL", model);
            vi.stubEnv("ARCHMAX_API_MODE", mode);
            vi.stubEnv("ARCHMAX_STREAMING", streaming ? "1" : "0");
            vi.stubEnv("ARCHMAX_REASONING_EFFORT", process.env.ARCHMAX_REASONING_EFFORT || "low");
            const log: Exchange[] = [];
            vi.stubGlobal("fetch", recordingFetch(log));
            const events: WorkflowLifecycleEvent[] = [];
            const agent = await createAgent({
              workflow: "live",
              tools: [lookupOrder],
              onEvent: (event) => events.push(event),
              workspace: { rootDir: FIXTURE, sessionStore: createMemorySessionStore() },
            });
            const session = `live-${Date.now()}`;

            const turn = await agent.workflow!.send(session, { message: "Compare orders ORD-1 and ORD-2." });
            expect(turn, turn.rejected ?? JSON.stringify(turn.exit)).toMatchObject({ kind: "parked", state: "review" });
            expect(turn.auditTrail.map((step) => step.to)).toEqual(["look-up", "compare", "review"]);
            const reply = await agent.workflow!.send(session, { message: "Which order was larger, in one sentence?" });
            expect(reply).toMatchObject({ kind: "parked", state: "review" });

            await Promise.all(log.map((exchange) => exchange.settled));
            expect(log.map((exchange) => exchange.status).filter((status) => status !== 200)).toEqual([]);
            usage.set(model, [
              ...(usage.get(model) ?? []),
              ...events.filter((event) => event.type === "model-usage"),
            ]);
            if (mode !== "responses") return;

            // Every reasoning item a response returned is in every later request, as it was serialized.
            const calls = log.filter((exchange) => exchange.url.endsWith("/responses"));
            let replayed = 0;
            calls.forEach((call, index) => {
              for (const earlier of calls.slice(0, index)) {
                for (const item of earlier.output.filter((entry) => entry.type === "reasoning")) {
                  expect(call.body, `call ${index + 1} lost a reasoning item`).toContain(JSON.stringify(item));
                  replayed++;
                }
              }
            });
            expect(replayed, `${model} returned no reasoning item to replay`).toBeGreaterThan(0);
          },
          TIMEOUT_MS,
        );
      }
    }

    // Once per model, in the first mode: the map is about what the model is told, not the transport.
    it(
      `${model}: plans its route from the workflow map`,
      async () => {
        vi.stubEnv("ARCHMAX_MODEL", model);
        vi.stubEnv("ARCHMAX_API_MODE", MODES[0]!);
        vi.stubEnv("ARCHMAX_REASONING_EFFORT", process.env.ARCHMAX_REASONING_EFFORT || "low");
        const log: Exchange[] = [];
        vi.stubGlobal("fetch", recordingFetch(log));
        const events: WorkflowLifecycleEvent[] = [];
        const agent = await createAgent({
          workflow: "live-map",
          tools: [lookupOrder],
          onEvent: (event) => events.push(event),
          workspace: { rootDir: FIXTURE, sessionStore: createMemorySessionStore() },
        });

        const turn = await agent.workflow!.send(`live-map-${Date.now()}`, {
          message:
            "Compare orders ORD-1 and ORD-2. Before your first tool call, list by slug every state " +
            "this request will pass through, in order.",
        });
        expect(turn, turn.rejected ?? JSON.stringify(turn.exit)).toMatchObject({ kind: "parked", state: "review" });
        // The map adds no moves: the path is the one the edges allow.
        expect(turn.auditTrail.map((step) => step.to)).toEqual(["look-up", "compare", "review"]);
        expect(log[0]?.body).toContain("## Workflow map");
        // `review` is two states ahead: only the map can have told the agent about it from `look-up`.
        const planned = events
          .filter((event) => event.type === "agent-text" && event.state === "look-up" && !event.partial)
          .map((event) => (event as Extract<WorkflowLifecycleEvent, { type: "agent-text" }>).text)
          .join("\n");
        expect(planned).toMatch(/review/);
      },
      TIMEOUT_MS,
    );

    if (/claude/i.test(model)) {
      it(`${model}: a later call reads the cache`, (ctx) => {
        const calls = usage.get(model) ?? [];
        if (calls.length < 2) ctx.skip(`${model} made no second call to check`);
        const read = calls.slice(1).reduce((sum, call) => sum + (call.cacheReadTokens ?? 0), 0);
        if (read === 0) {
          ctx.skip(
            `${model} read no cached tokens: on the Responses API, turn on LiteLLM's \`enable_anthropic_prompt_caching\` ` +
              "(or `cache_control_injection_points` on a provider it skips, such as openrouter/), and check the prompt is past the model's cache minimum",
          );
        }
        expect(read).toBeGreaterThan(0);
      });
    }
  }
});
