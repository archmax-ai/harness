/**
 * Provider prompt caching: the tool schemas and the static system prompt, re-sent on
 * every model call of a turn, and on Claude behind an OpenAI-compatible endpoint the
 * session's messages as well.
 *
 * LangChain owns the provider mechanics where it has them: a native
 * `ChatAnthropic` or `ChatBedrockConverse` gets LangChain's own caching
 * middleware, which caches up to the request's last message. The one case with no
 * built-in is the default — Claude reached through an OpenAI-compatible endpoint —
 * where the runtime places explicit `cache_control` breakpoints itself: the workflow
 * middleware marks the static system block, and {@link threadCacheMiddleware} marks
 * the call's last message and the message that opened the turn. Anything else is a
 * no-op (OpenAI and Gemini cache prefixes automatically).
 */

import { HumanMessage, isBaseMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import {
  anthropicPromptCachingMiddleware,
  bedrockPromptCachingMiddleware,
  createMiddleware,
  type AgentMiddleware,
} from "langchain";
import { asModelCallResult, type AnyModelCallHandler, type AnyModelCallRequest } from "../core/deepagents.js";

export const CACHE_TTLS = ["5m", "1h"] as const;
export type CacheTtl = (typeof CACHE_TTLS)[number];

export const DEFAULT_CACHE_TTL: CacheTtl = "5m";

export function isCacheTtl(value: unknown): value is CacheTtl {
  return typeof value === "string" && (CACHE_TTLS as readonly string[]).includes(value);
}

/**
 * How caching is applied: `anthropic-native` / `bedrock-native` via LangChain's
 * middlewares; `anthropic-compat` via explicit markers on the static system block,
 * the call's last message and the turn's opening message; `unsupported` when
 * requested for a model with no known mechanism; `off`.
 */
export type PromptCacheStrategy =
  | "anthropic-native"
  | "bedrock-native"
  | "anthropic-compat"
  | "off"
  | "unsupported";

/**
 * The strategies LangChain implements as graph-level provider middleware. They
 * cannot vary per model call, which is why a state whose model wants a different
 * one is reported at assembly rather than silently mis-cached.
 */
export const NATIVE_CACHE_STRATEGIES: ReadonlySet<PromptCacheStrategy> = new Set([
  "anthropic-native",
  "bedrock-native",
]);

export interface PromptCacheConfig {
  enabled: boolean;
  ttl: CacheTtl;
}

export interface PromptCacheOptions {
  enabled?: boolean;
  ttl?: string;
}

/** A `cache_control` marker as Anthropic and its gateways accept it. */
export interface CacheControlMarker {
  type: "ephemeral";
  ttl: CacheTtl;
}

export function cacheControl(ttl: CacheTtl): CacheControlMarker {
  return { type: "ephemeral", ttl };
}

function modelName(model: unknown): string {
  const named = model as { getName?: () => string };
  try {
    return typeof named?.getName === "function" ? named.getName() : "";
  } catch {
    return "";
  }
}

/** The provider's model id, however the client exposes it. */
export function modelIdOf(model: unknown): string {
  const candidate = model as {
    model?: unknown;
    modelName?: unknown;
    _defaultConfig?: { model?: unknown };
  };
  for (const value of [candidate?.model, candidate?.modelName, candidate?._defaultConfig?.model]) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

const ANTHROPIC_MODEL_ID = /claude|anthropic/i;
/** Bedrock caches only these model families (mirrors LangChain's own check). */
const BEDROCK_CACHEABLE_ID = /anthropic\.claude|amazon\.nova/i;

/**
 * Pick the mechanism for `model`, with the same client/provider tests LangChain's
 * middlewares apply, so a `*-native` strategy is exactly one that middleware acts on.
 */
export function resolveCacheStrategy(model: unknown, enabled: boolean): PromptCacheStrategy {
  if (!enabled || !model) return "off";
  const name = modelName(model);
  const provider = (model as { _defaultConfig?: { modelProvider?: unknown } })?._defaultConfig
    ?.modelProvider;
  const id = modelIdOf(model);

  if (name === "ChatAnthropic" || (name === "ConfigurableModel" && provider === "anthropic")) {
    return "anthropic-native";
  }
  const isBedrock =
    name === "ChatBedrockConverse" ||
    (name === "ConfigurableModel" && (provider === "bedrock" || provider === "aws"));
  if (isBedrock) return BEDROCK_CACHEABLE_ID.test(id) ? "bedrock-native" : "unsupported";

  if (ANTHROPIC_MODEL_ID.test(id) || ANTHROPIC_MODEL_ID.test(name)) return "anthropic-compat";
  return "unsupported";
}

/**
 * The LangChain provider middleware for `strategy`, or `null` when none is
 * needed. `minMessagesToCache: 1` because the prefix is large from the first
 * call; `unsupportedModelBehavior: "ignore"` because the strategy was already
 * reported through `onEvent`.
 */
export function createProviderCacheMiddleware(
  strategy: PromptCacheStrategy,
  ttl: CacheTtl,
): AgentMiddleware | null {
  const options = { ttl, minMessagesToCache: 1, unsupportedModelBehavior: "ignore" } as const;
  if (strategy === "anthropic-native") {
    return anthropicPromptCachingMiddleware(options) as unknown as AgentMiddleware;
  }
  if (strategy === "bedrock-native") {
    return bedrockPromptCachingMiddleware(options) as unknown as AgentMiddleware;
  }
  return null;
}

/** Precedence host option → workflow spec → env → default (on, 5m). A bad `ttl` falls back rather than failing a run. */
export function resolvePromptCacheConfig(sources: {
  option?: PromptCacheOptions | undefined;
  spec?: { enabled?: boolean; ttl?: string } | undefined;
  env?: { enabled?: boolean; ttl?: string } | undefined;
}): PromptCacheConfig {
  const { option, spec, env } = sources;
  const enabled = option?.enabled ?? spec?.enabled ?? env?.enabled ?? true;
  const ttlCandidate = option?.ttl ?? spec?.ttl ?? env?.ttl;
  return { enabled, ttl: isCacheTtl(ttlCandidate) ? ttlCandidate : DEFAULT_CACHE_TTL };
}

/**
 * The marker a call on a model with `strategy` carries on its static system block and its
 * messages, or `undefined`: the runtime marks blocks itself only for Claude behind an
 * OpenAI-compatible endpoint, where LangChain has no caching middleware.
 */
export function compatCacheMarker(strategy: PromptCacheStrategy, ttl: CacheTtl): CacheControlMarker | undefined {
  return strategy === "anthropic-compat" ? cacheControl(ttl) : undefined;
}

/** A content block as sent; `cache_control` is a provider extension the core union does not model. */
type Block = Record<string, unknown> & { type: string };

/**
 * Whether `ChatOpenAI` carries a marker on `block` to the provider: a non-empty text block,
 * or an OpenAI-format `image_url` block (what the image reads attach). It rebuilds
 * LangChain's standard data blocks, dropping the marker, and Anthropic refuses a marker on
 * an empty text block.
 */
function carriesMarker(block: unknown): boolean {
  if (typeof block !== "object" || block === null) return false;
  const { type, text } = block as { type?: unknown; text?: unknown };
  return (type === "text" && typeof text === "string" && text !== "") || type === "image_url";
}

/** A copy of `message` with `content`: the same class, id and fields; the original is left as it was. */
function withContent(message: BaseMessage, content: Block[]): BaseMessage {
  const copy = Object.assign(Object.create(Object.getPrototypeOf(message) as object) as BaseMessage, message);
  copy.content = content as BaseMessage["content"];
  return copy;
}

/**
 * A user or tool message with string content as one text block, so each message is sent in
 * the same form whether a call marks it or not: a gateway that told a string from one text
 * block would otherwise miss the cache from the first message one call marked and the next
 * did not. An assistant message is never marked and is sent as it is; an empty one too.
 */
function asBlocks(message: BaseMessage): BaseMessage {
  if (typeof message.content !== "string" || message.content === "") return message;
  if (!HumanMessage.isInstance(message) && !ToolMessage.isInstance(message)) return message;
  return withContent(message, [{ type: "text", text: message.content }]);
}

/** `message` with `marker` on its last block that carries one, or `message` itself when none does. */
function marked(message: BaseMessage, marker: CacheControlMarker): BaseMessage {
  const { content } = message;
  if (!Array.isArray(content)) return message;
  let at = content.length - 1;
  while (at >= 0 && !carriesMarker(content[at])) at -= 1;
  if (at < 0) return message;
  const blocks = [...content] as Block[];
  blocks[at] = { ...blocks[at]!, cache_control: marker };
  return withContent(message, blocks);
}

/**
 * The index in `messages` of the message that opened the turn: the last human message the
 * session keeps, found by its id. The session's messages are asked rather than the
 * request's, because the request also carries the image reads' messages, which are human
 * messages too. `-1` when the request does not carry it (summarized away).
 */
function openingIndex(messages: readonly BaseMessage[], kept: readonly unknown[]): number {
  let opening: BaseMessage | undefined;
  for (let i = kept.length - 1; i >= 0 && !opening; i -= 1) {
    const message = kept[i];
    if (isBaseMessage(message) && HumanMessage.isInstance(message)) opening = message;
  }
  if (!opening) return -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message === opening || (opening.id !== undefined && message?.id === opening.id)) return i;
  }
  return -1;
}

/**
 * The request's messages with `marker` on the last markable block of two of them: the
 * call's last message, so each call reads what the call before it wrote and writes only
 * what is new since; and the message that opened the turn, a read point at the same
 * position on every call of the turn, which keeps the earlier turns cached where a
 * gateway drops a marker on a tool result. One message on a turn's first call. With the
 * static system block's marker that is three breakpoints, within Anthropic's four.
 *
 * Every user and tool message is sent as content blocks. Changed messages are copies;
 * `messages` and its messages are never changed, so the session keeps its messages
 * unmarked and markers never pile up from one call to the next. `messages` itself when
 * nothing changes.
 */
export function withThreadCacheMarkers(
  messages: readonly BaseMessage[],
  kept: readonly unknown[],
  marker: CacheControlMarker,
): readonly BaseMessage[] {
  if (messages.length === 0) return messages;
  const sent = messages.map(asBlocks);
  for (const at of new Set([messages.length - 1, openingIndex(messages, kept)])) {
    if (at >= 0) sent[at] = marked(sent[at]!, marker);
  }
  return sent.every((message, i) => message === messages[i]) ? messages : sent;
}

export const THREAD_CACHE_MIDDLEWARE_NAME = "ThreadPromptCache";

/**
 * The middleware that caches the session's messages on Claude behind an
 * OpenAI-compatible endpoint: for a call `markerFor` gives a marker, it hands the model
 * the request with {@link withThreadCacheMarkers}' messages, and returns no state
 * update. Installed innermost of the runtime's own, after the image reads, so the
 * markers land on the messages as sent.
 */
export function threadCacheMiddleware(
  markerFor: (request: AnyModelCallRequest) => CacheControlMarker | undefined,
): AgentMiddleware {
  return createMiddleware({
    name: THREAD_CACHE_MIDDLEWARE_NAME,
    wrapModelCall: async (request: AnyModelCallRequest, handler: AnyModelCallHandler) => {
      const marker = markerFor(request);
      const kept = (request.state as { messages?: unknown } | undefined)?.messages;
      const messages = marker
        ? withThreadCacheMarkers(request.messages, Array.isArray(kept) ? kept : [], marker)
        : request.messages;
      const next = messages === request.messages ? request : { ...request, messages: messages as BaseMessage[] };
      return asModelCallResult(await handler(next), "prompt cache");
    },
  }) as unknown as AgentMiddleware;
}
