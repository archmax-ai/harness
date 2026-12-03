import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  AIMessage,
  ChatMessage,
  HumanMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { runtimeNote } from "./core/messages.js";
import {
  BUNDLED_AUTHORING_SKILL_DIR,
  createChatModel,
  defaultModelFactory,
  loadEnv,
  type AgentEnv,
  type ModelRole,
} from "./env.js";
import { createJudgeModel } from "./testing/grade.js";

const KEYS = [
  "ARCHMAX_API_BASE_URL",
  "ARCHMAX_API_KEY",
  "ARCHMAX_MODEL",
  "ARCHMAX_TEMPERATURE",
  "ARCHMAX_MAX_TOKENS",
  "ARCHMAX_STREAMING",
];

function clearAll(): void {
  for (const key of KEYS) vi.stubEnv(key, "");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("BUNDLED_AUTHORING_SKILL_DIR", () => {
  it("resolves to an existing directory containing the archmax-harness authoring skill", () => {
    expect(existsSync(BUNDLED_AUTHORING_SKILL_DIR)).toBe(true);
    expect(existsSync(join(BUNDLED_AUTHORING_SKILL_DIR, "archmax-harness", "SKILL.md"))).toBe(true);
    expect(existsSync(join(BUNDLED_AUTHORING_SKILL_DIR, "archmax-harness", "references"))).toBe(
      true,
    );
  });
});

describe("loadDotenv precedence", () => {
  /**
   * A fresh copy of the module, so its import-time cwd load runs against `dir`
   * and its record of what came from a `.env` starts empty.
   */
  async function freshEnvModule(dir: string) {
    process.chdir(dir);
    vi.resetModules();
    return (await import("./env.js")) as typeof import("./env.js");
  }

  const NAMES = ["ARCHMAX_MODEL", "ARCHMAX_API_KEY", "ARCHMAX_DOTENV_PROBE"];
  const originalCwd = process.cwd();
  let saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));
    for (const n of NAMES) delete process.env[n];
  });

  afterEach(() => {
    process.chdir(originalCwd);
    for (const [n, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[n];
      else process.env[n] = v;
    }
    vi.resetModules();
  });

  it("lets the workspace root override a .env in the process's working directory", async () => {
    // The cwd `.env` is loaded at import time for convenience; the workspace
    // root is the source of truth and must win over it (issue #23).
    const cwdDir = mkdtempSync(join(tmpdir(), "archmax-cwd-"));
    const wsDir = mkdtempSync(join(tmpdir(), "archmax-ws-"));
    writeFileSync(join(cwdDir, ".env"), "ARCHMAX_MODEL=cwd-model\nARCHMAX_API_KEY=cwd-key\n");
    writeFileSync(join(wsDir, ".env"), "ARCHMAX_MODEL=ws-model\n");

    const env = await freshEnvModule(cwdDir);
    expect(process.env.ARCHMAX_MODEL).toBe("cwd-model");

    env.loadDotenv(wsDir);
    expect(process.env.ARCHMAX_MODEL).toBe("ws-model");
    // A key only the cwd file declares is not unset by the later load.
    expect(process.env.ARCHMAX_API_KEY).toBe("cwd-key");
  });

  it("never overrides a variable that came from the real environment", async () => {
    const wsDir = mkdtempSync(join(tmpdir(), "archmax-ws-"));
    writeFileSync(join(wsDir, ".env"), "ARCHMAX_DOTENV_PROBE=from-file\n");
    process.env.ARCHMAX_DOTENV_PROBE = "from-real-env";

    const env = await freshEnvModule(wsDir);
    env.loadDotenv(wsDir);

    expect(process.env.ARCHMAX_DOTENV_PROBE).toBe("from-real-env");
  });
});

describe("loadEnv", () => {
  it("reads canonical ARCHMAX_* variables", () => {
    clearAll();
    vi.stubEnv("ARCHMAX_API_BASE_URL", "https://example.test/v1");
    vi.stubEnv("ARCHMAX_API_KEY", "key-1");
    vi.stubEnv("ARCHMAX_MODEL", "model-1");
    vi.stubEnv("ARCHMAX_TEMPERATURE", "0.5");
    expect(loadEnv()).toEqual({
      apiBaseUrl: "https://example.test/v1",
      apiKey: "key-1",
      model: "model-1",
      temperature: 0.5,
      maxTokens: undefined,
    });
  });

  it("names the canonical variable in the missing-variable error", () => {
    clearAll();
    expect(() => loadEnv()).toThrow(/ARCHMAX_API_BASE_URL/);
  });

  it("parses the ARCHMAX_STREAMING opt-out", () => {
    clearAll();
    vi.stubEnv("ARCHMAX_API_BASE_URL", "https://example.test/v1");
    vi.stubEnv("ARCHMAX_API_KEY", "key-1");
    vi.stubEnv("ARCHMAX_MODEL", "model-1");
    expect(loadEnv().streaming).toBeUndefined();
    vi.stubEnv("ARCHMAX_STREAMING", "0");
    expect(loadEnv().streaming).toBe(false);
    vi.stubEnv("ARCHMAX_STREAMING", "true");
    expect(loadEnv().streaming).toBe(true);
    vi.stubEnv("ARCHMAX_STREAMING", "maybe");
    expect(() => loadEnv()).toThrow(/ARCHMAX_STREAMING/);
  });
});

describe("createChatModel streaming", () => {
  it("streams by default and honors the opt-out", () => {
    const base: AgentEnv = {
      apiBaseUrl: "https://example.test/v1",
      apiKey: "key",
      model: "model-x",
    };
    expect(createChatModel(base).streaming).toBe(true);
    expect(createChatModel({ ...base, streaming: false }).streaming).toBe(false);
  });
});

/**
 * The provider's two message-conversion seams, reached the way the provider's own
 * streaming/generate loops reach them. Exercising them directly is what keeps
 * these tests offline while still running the real converters.
 */
interface ConverterSeam {
  completions: {
    _convertCompletionsDeltaToBaseMessageChunk: (
      delta: Record<string, unknown>,
      rawResponse: unknown,
      defaultRole?: string,
    ) => { type: string; tool_call_chunks?: { name?: string; args?: string }[] };
    _convertCompletionsMessageToBaseMessage: (
      message: Record<string, unknown>,
      rawResponse: unknown,
    ) => { type: string };
  };
}

const seamOf = (model: unknown): ConverterSeam["completions"] =>
  (model as unknown as ConverterSeam).completions;

const RAW_CHUNK = { id: "chatcmpl-1", model: "model-x", choices: [{ index: 0, delta: {} }] };
const RAW_RESPONSE = { id: "chatcmpl-1", model: "model-x", choices: [{ index: 0 }] };

describe("createChatModel role normalization", () => {
  const env: AgentEnv = {
    apiBaseUrl: "https://example.test/v1",
    apiKey: "key",
    model: "model-x",
  };

  it("reads a streaming delta that names no role as the assistant's turn", () => {
    // Plain `ChatOpenAI` builds a generic ChatMessageChunk here, which poisons
    // the whole concatenated reply — every later AIMessageChunk merges into it.
    const chunk = seamOf(createChatModel(env))._convertCompletionsDeltaToBaseMessageChunk(
      { content: "hello" },
      RAW_CHUNK,
      undefined,
    );
    expect(chunk.type).toBe("ai");
  });

  it("keeps tool-call chunks parseable on a role-less delta", () => {
    const chunk = seamOf(createChatModel(env))._convertCompletionsDeltaToBaseMessageChunk(
      {
        content: "",
        tool_calls: [{ index: 0, id: "call_1", function: { name: "ls", arguments: '{"path":' } }],
      },
      RAW_CHUNK,
      undefined,
    );
    expect(chunk.type).toBe("ai");
    expect(chunk.tool_call_chunks?.[0]).toMatchObject({ name: "ls", args: '{"path":' });
  });

  it("reads a role from another API's vocabulary as the assistant's turn", () => {
    // What a proxy fronting a non-OpenAI provider passes through.
    const chunk = seamOf(createChatModel(env))._convertCompletionsDeltaToBaseMessageChunk(
      { role: "model", content: "hello" },
      RAW_CHUNK,
    );
    expect(chunk.type).toBe("ai");
  });

  it("leaves a turn the protocol defines as somebody else's alone", () => {
    const seam = seamOf(createChatModel(env));
    expect(seam._convertCompletionsDeltaToBaseMessageChunk({ role: "user" }, RAW_CHUNK).type).toBe(
      "human",
    );
    // A role named on an earlier delta is carried forward by the caller, not
    // overridden here.
    expect(
      seam._convertCompletionsDeltaToBaseMessageChunk({ content: "x" }, RAW_CHUNK, "user").type,
    ).toBe("human");
  });

  it("reads a non-streaming response that names no role as the assistant's turn", () => {
    const message = seamOf(createChatModel(env))._convertCompletionsMessageToBaseMessage(
      { content: "hello" },
      RAW_RESPONSE,
    );
    expect(message.type).toBe("ai");
  });

  it("survives withConfig, which rebuilds the model from its fields", () => {
    const reconfigured = createChatModel(env).withConfig({ tags: ["t"] });
    const chunk = seamOf(reconfigured)._convertCompletionsDeltaToBaseMessageChunk(
      { content: "hello" },
      RAW_CHUNK,
      undefined,
    );
    expect(chunk.type).toBe("ai");
  });
});

describe("createChatModel reasoning passback", () => {
  const env: AgentEnv = {
    apiBaseUrl: "https://example.test/v1",
    apiKey: "key",
    model: "model-x",
  };

  type Json = Record<string, unknown>;

  /**
   * Run one model call against a stubbed endpoint that answers with `reply`: one
   * whole message, or, when streaming, the deltas it is streamed as (a single
   * `reply` is streamed as one delta). Returns the request's messages and the
   * message the model returned.
   */
  async function call(
    messages: BaseMessage[],
    streaming: boolean,
    reply: Json | Json[] = { content: "ok" },
    callbacks?: BaseCallbackHandler[],
    model = env.model,
  ): Promise<{ sent: Json[]; message: BaseMessage }> {
    const deltas = Array.isArray(reply) ? reply : [reply];
    let body: { messages: Json[] } | undefined;
    const fetchStub = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (!String(url).startsWith(env.apiBaseUrl)) throw new Error(`offline: ${String(url)}`);
      body = JSON.parse(String(init?.body));
      if (streaming) {
        const sse = deltas
          .map((delta, i) => {
            const d = i === 0 ? { role: "assistant", ...delta } : delta;
            return `data: ${JSON.stringify({ ...RAW_CHUNK, choices: [{ index: 0, delta: d }] })}\n\n`;
          })
          .join("");
        return new Response(`${sse}data: [DONE]\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      }
      return Response.json({
        ...RAW_RESPONSE,
        choices: [
          { index: 0, message: { role: "assistant", ...deltas[0] }, finish_reason: "stop" },
        ],
      });
    });
    try {
      const chat = createChatModel({ ...env, model, streaming });
      // A streamed call estimates its tokens, which would fetch a tokenizer (and
      // retry with backoff) through the stub.
      vi.spyOn(
        (chat as unknown as { completions: { getNumTokens(text: unknown): Promise<number> } })
          .completions,
        "getNumTokens",
      ).mockResolvedValue(1);
      const message = await chat.invoke(messages, { callbacks });
      return { sent: body!.messages, message };
    } finally {
      fetchStub.mockRestore();
    }
  }

  async function sentMessages(messages: BaseMessage[], streaming: boolean): Promise<Json[]> {
    return (await call(messages, streaming)).sent;
  }

  const assistantParams = (sent: Json[]): Json[] => sent.filter((m) => m.role === "assistant");

  const thinkingTurn = (): BaseMessage[] => [
    new HumanMessage("refund order 7"),
    new AIMessage({
      content: "",
      tool_calls: [{ id: "call_1", name: "fetch", args: {} }],
      additional_kwargs: { reasoning_content: "look the order up first" },
    }),
    new ToolMessage({ content: "order 7", tool_call_id: "call_1" }),
    ...runtimeNote("decision", "[decision] fetch -> check-fetch"),
  ];

  for (const streaming of [false, true]) {
    it(`sends reasoning back, and an empty one on runtime notes (streaming: ${streaming})`, async () => {
      const assistant = (await sentMessages(thinkingTurn(), streaming)).filter(
        (m) => m.role === "assistant",
      );
      expect(assistant.map((m) => m.reasoning_content)).toEqual(["look the order up first", ""]);
    });
  }

  const REASONING_FIELDS = ["reasoning_content", "reasoning_details", "thinking_blocks"];
  const sentFields = (sent: Json[]): boolean =>
    sent.some((m) => REASONING_FIELDS.some((field) => field in m));

  it("leaves a request with no reasoning anywhere untouched", async () => {
    const sent = await sentMessages(
      [new HumanMessage("hi"), new AIMessage("hello"), new HumanMessage("again")],
      false,
    );
    expect(sent.some((m) => REASONING_FIELDS.some((field) => field in m))).toBe(false);
  });

  // Shapes recorded from a LiteLLM proxy; the encrypted blobs are shortened.
  const ENCRYPTED = {
    type: "reasoning.encrypted",
    data: "gAAAAABrEUiaPBSBT_11D6r",
    format: "azure-openai-responses-v1",
    id: "rs_0813587c82e7ff07",
    index: 0,
  };
  const REDACTED = { type: "redacted_thinking", data: "cnNuX2V5SmhiR2NpT2lKRlV6" };

  /** The turn's next request after `message`: its tool call answered. */
  const followUp = (message: BaseMessage): BaseMessage[] => [
    new HumanMessage("which order ships first?"),
    message,
    new ToolMessage({ content: "2026-12-10", tool_call_id: "call_1" }),
  ];
  const TOOL_CALL = [
    { id: "call_1", type: "function", function: { name: "get_order", arguments: "{}" } },
  ];

  describe("keeps each response's reasoning", () => {
    for (const streaming of [false, true]) {
      it(`moves OpenRouter's nested reasoning_details up and drops provider_specific_fields (streaming: ${streaming})`, async () => {
        const { message } = await call([new HumanMessage("hi")], streaming, {
          tool_calls: TOOL_CALL,
          provider_specific_fields: { refusal: null, reasoning_details: [ENCRYPTED] },
        });
        expect(message.additional_kwargs.reasoning_details).toEqual([ENCRYPTED]);
        expect(message.additional_kwargs).not.toHaveProperty("provider_specific_fields");
      });

      it(`reads the nested reasoning_details under an empty top-level one (streaming: ${streaming})`, async () => {
        const { message } = await call([new HumanMessage("hi")], streaming, {
          content: "ok",
          reasoning_details: [],
          provider_specific_fields: { reasoning_details: [ENCRYPTED] },
        });
        expect(message.additional_kwargs.reasoning_details).toEqual([ENCRYPTED]);
      });

      it(`sends reasoning back to the model it came from only (streaming: ${streaming})`, async () => {
        const first = await call([new HumanMessage("hi")], streaming, {
          tool_calls: TOOL_CALL,
          reasoning_content: "look it up",
          reasoning_details: [ENCRYPTED],
          thinking_blocks: [REDACTED],
        });
        const same = await call(followUp(first.message), streaming);
        expect(assistantParams(same.sent)[0]).toMatchObject({
          reasoning_content: "look it up",
          reasoning_details: [ENCRYPTED],
          thinking_blocks: [REDACTED],
        });
        const other = await call(
          followUp(first.message),
          streaming,
          undefined,
          undefined,
          "model-y",
        );
        expect(sentFields(other.sent)).toBe(false);
      });

      it(`keeps a top-level reasoning_details (streaming: ${streaming})`, async () => {
        const { message } = await call([new HumanMessage("hi")], streaming, {
          content: "ok",
          reasoning_details: [ENCRYPTED],
        });
        expect(message.additional_kwargs.reasoning_details).toEqual([ENCRYPTED]);
      });

      it(`keeps Bedrock's thinking_blocks (streaming: ${streaming})`, async () => {
        const { message } = await call([new HumanMessage("hi")], streaming, {
          tool_calls: TOOL_CALL,
          reasoning_content: "",
          thinking_blocks: [REDACTED],
          provider_specific_fields: {
            reasoningContentBlocks: [{ redactedContent: REDACTED.data }],
          },
        });
        expect(message.additional_kwargs.thinking_blocks).toEqual([REDACTED]);
        expect(message.additional_kwargs).not.toHaveProperty("provider_specific_fields");
      });

      it(`sends the reasoning back on the turn's next request, byte for byte (streaming: ${streaming})`, async () => {
        const first = await call([new HumanMessage("hi")], streaming, {
          tool_calls: TOOL_CALL,
          provider_specific_fields: { reasoning_details: [ENCRYPTED] },
          thinking_blocks: [REDACTED],
        });
        const { sent } = await call(followUp(first.message), streaming);
        const [assistant] = assistantParams(sent);
        expect(assistant.reasoning_details).toEqual([ENCRYPTED]);
        expect(assistant.thinking_blocks).toEqual([REDACTED]);
        expect(assistant).not.toHaveProperty("provider_specific_fields");
      });
    }
  });

  describe("assembles streamed reasoning into the unstreamed value", () => {
    const text = (chunk: string, withFormat: boolean): Json => ({
      provider_specific_fields: {
        reasoning_details: [
          {
            type: "reasoning.text",
            text: chunk,
            ...(withFormat ? { format: "openai-responses-v1" } : {}),
            index: 0,
          },
        ],
      },
    });
    const whole = {
      type: "reasoning.text",
      text: "Look both up, then compare.",
      format: "openai-responses-v1",
      index: 0,
    };
    const encrypted = { ...ENCRYPTED, index: 1 };

    for (const formatOnEveryDelta of [true, false]) {
      it(`one indexed item across deltas, format ${formatOnEveryDelta ? "on every delta" : "once"}`, async () => {
        const { message } = await call([new HumanMessage("hi")], true, [
          text("Look both up, ", true),
          text("then compare.", formatOnEveryDelta),
          { provider_specific_fields: { reasoning_details: [encrypted] } },
          { tool_calls: [{ index: 0, ...TOOL_CALL[0] }] },
        ]);
        expect(message.additional_kwargs.reasoning_details).toEqual([whole, encrypted]);
      });
    }

    it("blocks without an index are whole blocks, kept in order", async () => {
      const second = { type: "redacted_thinking", data: "c2Vjb25k" };
      const { message } = await call([new HumanMessage("hi")], true, [
        { thinking_blocks: [REDACTED] },
        { thinking_blocks: [second] },
        { content: "ok" },
      ]);
      expect(message.additional_kwargs.thinking_blocks).toEqual([REDACTED, second]);
    });

    it("joins LiteLLM's indexless thinking deltas into one block per signature", async () => {
      const thinking = (chunk: string, signature = ""): Json => ({
        thinking_blocks: [{ type: "thinking", thinking: chunk, signature }],
      });
      const { message } = await call([new HumanMessage("hi")], true, [
        thinking("Look both "),
        thinking("up."),
        thinking("", "EqQB"),
        { thinking_blocks: [REDACTED] },
        thinking("Then compare."),
        thinking("", "EqQC"),
        { content: "ok" },
      ]);
      expect(message.additional_kwargs.thinking_blocks).toEqual([
        { type: "thinking", thinking: "Look both up.", signature: "EqQB" },
        REDACTED,
        { type: "thinking", thinking: "Then compare.", signature: "EqQC" },
      ]);
    });

    it("joins an indexed item's data sent in pieces", async () => {
      const piece = (data: string): Json => ({
        provider_specific_fields: { reasoning_details: [{ ...ENCRYPTED, data }] },
      });
      const { message } = await call([new HumanMessage("hi")], true, [
        piece("gAAAAABrEUia"),
        piece("PBSBT_11D6r"),
        { content: "ok" },
      ]);
      expect(message.additional_kwargs.reasoning_details).toEqual([ENCRYPTED]);
    });

    it("on the agent loop's path: a handler preferring streaming, as LangGraph's messages mode", async () => {
      // With such a handler LangChain aggregates `_streamResponseChunks` itself
      // instead of calling `_generate`.
      class PrefersStreaming extends BaseCallbackHandler {
        name = "prefers-streaming";
        lc_prefer_streaming = true;
      }
      const { message } = await call(
        [new HumanMessage("hi")],
        true,
        [text("Look both up, ", true), text("then compare.", true), { content: "ok" }],
        [new PrefersStreaming()],
      );
      expect(message.additional_kwargs.reasoning_details).toEqual([whole]);
    });
  });

  describe("sends each field back on every assistant turn", () => {
    const reasoned = (kwargs: Json, id: string): AIMessage =>
      new AIMessage({
        content: "",
        tool_calls: [{ id, name: "get_order", args: {} }],
        additional_kwargs: kwargs,
      });

    it("empty on a model turn without reasoning and on a runtime note; absent when no turn has it", async () => {
      const sent = await sentMessages(
        [
          new HumanMessage("which order ships first?"),
          reasoned({ reasoning_details: [ENCRYPTED] }, "call_1"),
          new ToolMessage({ content: "A-17", tool_call_id: "call_1" }),
          reasoned({}, "call_2"),
          new ToolMessage({ content: "B-42", tool_call_id: "call_2" }),
          ...runtimeNote("decision", "[decision] lookup -> compare"),
        ],
        false,
      );
      const assistant = assistantParams(sent);
      expect(assistant.map((m) => m.reasoning_details)).toEqual([[ENCRYPTED], [], []]);
      expect(assistant.some((m) => "thinking_blocks" in m || "reasoning_content" in m)).toBe(false);
    });

    it("decides each field independently", async () => {
      const sent = await sentMessages(
        [
          new HumanMessage("which order ships first?"),
          reasoned({ thinking_blocks: [REDACTED] }, "call_1"),
          new ToolMessage({ content: "A-17", tool_call_id: "call_1" }),
          reasoned({ reasoning_details: [ENCRYPTED], reasoning_content: "compare" }, "call_2"),
          new ToolMessage({ content: "B-42", tool_call_id: "call_2" }),
        ],
        false,
      );
      const assistant = assistantParams(sent);
      expect(assistant.map((m) => m.thinking_blocks)).toEqual([[REDACTED], []]);
      expect(assistant.map((m) => m.reasoning_details)).toEqual([[], [ENCRYPTED]]);
      expect(assistant.map((m) => m.reasoning_content)).toEqual(["", "compare"]);
    });

    it("attaches nothing when the request's assistant turns can't be paired with the messages", async () => {
      // A generic message with the assistant role is sent as an assistant turn
      // but is no AI message: one param more than there are messages to pair.
      const sent = await sentMessages(
        [
          new HumanMessage("which order ships first?"),
          new ChatMessage("checking", "assistant"),
          reasoned(
            { reasoning_content: "x", reasoning_details: [ENCRYPTED], thinking_blocks: [REDACTED] },
            "call_1",
          ),
          new ToolMessage({ content: "A-17", tool_call_id: "call_1" }),
        ],
        false,
      );
      expect(assistantParams(sent)).toHaveLength(2);
      expect(sent.some((m) => REASONING_FIELDS.some((field) => field in m))).toBe(false);
    });
  });
});

const FAKE_ENV: AgentEnv = {
  apiBaseUrl: "https://example.test/v1",
  apiKey: "key",
  model: "model-x",
  temperature: undefined,
  maxTokens: undefined,
};

describe("defaultModelFactory", () => {
  it("returns the env-configured model for every role (role-independent default)", () => {
    for (const role of ["agent", "judge", "grader"] as ModelRole[]) {
      const model = defaultModelFactory(role, () => FAKE_ENV) as { model?: string };
      expect(model.model).toBe("model-x");
    }
  });
});

describe("createJudgeModel model factory routing", () => {
  function stubEnvVars(): void {
    clearAll();
    vi.stubEnv("ARCHMAX_API_BASE_URL", "https://example.test/v1");
    vi.stubEnv("ARCHMAX_API_KEY", "key");
    vi.stubEnv("ARCHMAX_MODEL", "env-model");
  }

  it("requests the judge role from a supplied factory when config has no judge model", () => {
    stubEnvVars();
    const roles: ModelRole[] = [];
    const sentinel = { __sentinel: true } as unknown as BaseChatModel;
    const factory = (role: ModelRole) => {
      roles.push(role);
      return sentinel;
    };
    const model = createJudgeModel({}, factory);
    expect(roles).toEqual(["judge"]);
    expect(model).toBe(sentinel);
  });

  it("never loads the environment for a factory that carries its own model", () => {
    // The host case: credentials come from the caller, not `ARCHMAX_*`. Loading
    // env eagerly would throw here and make a `judge:` expectation unrunnable.
    clearAll();
    const sentinel = { __sentinel: true } as unknown as BaseChatModel;
    expect(createJudgeModel({}, () => sentinel)).toBe(sentinel);
  });

  it("passes a thunk the factory may call to reach the env-configured model", () => {
    stubEnvVars();
    const model = createJudgeModel({}, (_role, env) => createChatModel(env())) as {
      model?: string;
    };
    expect(model.model).toBe("env-model");
  });

  it("applies a config.judge.model override to the env the factory is handed", () => {
    stubEnvVars();
    const model = createJudgeModel({ judge: { model: "override-model" } }, (_role, env) =>
      createChatModel(env()),
    ) as { model?: string };
    expect(model.model).toBe("override-model");
  });

  it("still asks the factory for the judge role when config names a model", () => {
    stubEnvVars();
    const roles: ModelRole[] = [];
    const sentinel = { __sentinel: true } as unknown as BaseChatModel;
    const model = createJudgeModel({ judge: { model: "override-model" } }, (role) => {
      roles.push(role);
      return sentinel;
    });
    expect(roles).toEqual(["judge"]);
    expect(model).toBe(sentinel);
  });
});
