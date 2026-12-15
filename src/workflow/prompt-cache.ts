/**
 * Prompt caching for Claude behind an OpenAI-compatible endpoint.
 *
 * Deep Agents caches the models LangChain has a caching middleware for: a `ChatAnthropic`
 * gets `anthropicPromptCachingMiddleware` and a `ChatBedrockConverse`
 * `bedrockPromptCachingMiddleware`, at their five-minute default. The env-configured model is
 * neither. It is a `ChatOpenAI`, and Claude reached through it (behind LiteLLM, OpenRouter or
 * another gateway) has no LangChain middleware. Over chat completions `ChatOpenAI` sends
 * Anthropic's content-block `cache_control` field on unchanged, and every such gateway honours
 * it, so {@link claudePromptCacheMiddleware} places that field itself, where LangChain's Bedrock
 * middleware puts its cache points: after the static system prompt and on the call's last
 * message, plus the message that opened the turn.
 *
 * Over the Responses API LangChain's converter drops `cache_control` from every input block,
 * so nothing is marked there. The endpoint caches instead (behind LiteLLM,
 * `enable_anthropic_prompt_caching`).
 */

import {
  HumanMessage,
  isBaseMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { createMiddleware, type AgentMiddleware } from "langchain";
import { asModelCallResult, type AnyModelCallHandler, type AnyModelCallRequest } from "../core/deepagents.js";

/**
 * The marker every placed breakpoint carries: Anthropic's ephemeral cache at the lifetime
 * LangChain's own caching middlewares default to.
 */
export const CACHE_CONTROL = { type: "ephemeral", ttl: "5m" } as const;

export const CLAUDE_PROMPT_CACHE_MIDDLEWARE_NAME = "ClaudePromptCache";

/** The same test of a model id the gateways and LangChain's caching apply to Claude. */
const CLAUDE_MODEL_ID = /claude|anthropic/i;

/** A content block as sent; `cache_control` is a provider extension the core union does not model. */
type Block = Record<string, unknown> & { type: string };

/** The provider's model id, however the client exposes it. */
export function modelIdOf(model: unknown): string {
  const candidate = model as { model?: unknown; modelName?: unknown } | null | undefined;
  for (const value of [candidate?.model, candidate?.modelName]) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

/**
 * Whether a call on `model` is marked: a `ChatOpenAI` (or a client built on it) serving a
 * Claude model id over chat completions. A native `ChatAnthropic` or `ChatBedrockConverse` is
 * Deep Agents' to cache, and a model on the Responses API keeps no marker.
 */
export function marksCallsOn(model: unknown): boolean {
  const named = model as { getName?: () => string; useResponsesApi?: unknown } | null | undefined;
  let name: string;
  try {
    name = typeof named?.getName === "function" ? named.getName() : "";
  } catch {
    return false;
  }
  if (!name.includes("ChatOpenAI")) return false;
  if (named?.useResponsesApi === true) return false;
  return CLAUDE_MODEL_ID.test(modelIdOf(model));
}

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

function hasMarker(content: unknown): boolean {
  return (
    Array.isArray(content) &&
    content.some((block) => typeof block === "object" && block !== null && "cache_control" in block)
  );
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

/** `message` with the marker on its last block that carries one, or `message` itself when none does. */
function marked(message: BaseMessage): BaseMessage {
  const { content } = message;
  if (!Array.isArray(content)) return message;
  let at = content.length - 1;
  while (at >= 0 && !carriesMarker(content[at])) at -= 1;
  if (at < 0) return message;
  const blocks = [...content] as Block[];
  blocks[at] = { ...blocks[at]!, cache_control: CACHE_CONTROL };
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
 * The request's messages with the marker on the last markable block of two of them: the
 * call's last message, so each call reads what the call before it wrote and writes only
 * what is new since; and the message that opened the turn, a read point at the same
 * position on every call of the turn, which keeps the earlier turns cached where a
 * gateway drops a marker on a tool result. One message on a turn's first call.
 *
 * Every user and tool message is sent as content blocks. Changed messages are copies;
 * `messages` and its messages are never changed, so the session keeps its messages
 * unmarked and markers never pile up from one call to the next. `messages` itself when
 * nothing changes.
 */
export function withThreadCacheMarkers(
  messages: readonly BaseMessage[],
  kept: readonly unknown[],
): readonly BaseMessage[] {
  if (messages.length === 0) return messages;
  const sent = messages.map(asBlocks);
  for (const at of new Set([messages.length - 1, openingIndex(messages, kept)])) {
    if (at >= 0) sent[at] = marked(sent[at]!);
  }
  return sent.every((message, i) => message === messages[i]) ? messages : sent;
}

/**
 * Which block of the system message the marker goes on: the `first` under governance, whose
 * system message is the static prefix and then the volatile "Current state" block, and the
 * `last` for a plain agent, whose system message does not change between calls. Deep Agents'
 * own middleware, which runs inside the runtime's, may still add a static section after it;
 * the last message's marker caches that with the rest.
 */
export type StaticSystemBlock = "first" | "last";

/**
 * The request's system message with the marker on the block that ends its static part, or
 * `undefined` when it has no block to mark. A string becomes one text block.
 */
export function withSystemCacheMarker(
  systemMessage: unknown,
  staticBlock: StaticSystemBlock,
): SystemMessage | undefined {
  const content = (systemMessage as { content?: unknown } | undefined)?.content;
  const blocks: Block[] =
    typeof content === "string"
      ? content
        ? [{ type: "text", text: content }]
        : []
      : Array.isArray(content)
        ? ([...content] as Block[])
        : [];
  const order = blocks.map((_, i) => i);
  if (staticBlock === "last") order.reverse();
  const at = order.find((i) => carriesMarker(blocks[i]));
  if (at === undefined) return undefined;
  blocks[at] = { ...blocks[at]!, cache_control: CACHE_CONTROL };
  return new SystemMessage({ content: blocks as SystemMessage["content"] });
}

/** Whether a request already carries a host's markers, on its system message or a message. */
function alreadyMarked(request: AnyModelCallRequest): boolean {
  if (hasMarker((request.systemMessage as { content?: unknown } | undefined)?.content)) return true;
  return request.messages.some((message) => hasMarker(message.content));
}

/**
 * Caches a Claude model's calls through an OpenAI-compatible endpoint over chat completions
 * (see {@link marksCallsOn}): the call is handed the request with Anthropic's `cache_control`
 * on the block that ends the static system prompt, on the call's last message and on the
 * message that opened the turn, three breakpoints within Anthropic's four. Any other call is
 * handed on as it is, and so is a request a host's middleware already marked: its markers
 * decide. It returns no state update, so the session keeps its messages unmarked.
 *
 * Installed innermost, after the host's middleware, so the markers land on the request as it
 * is sent, and on the model in force for the call's state.
 */
export function claudePromptCacheMiddleware(staticBlock: StaticSystemBlock): AgentMiddleware {
  return createMiddleware({
    name: CLAUDE_PROMPT_CACHE_MIDDLEWARE_NAME,
    wrapModelCall: async (request: AnyModelCallRequest, handler: AnyModelCallHandler) => {
      if (!marksCallsOn(request.model) || alreadyMarked(request)) {
        return asModelCallResult(await handler(request), "prompt cache");
      }
      const kept = (request.state as { messages?: unknown } | undefined)?.messages;
      const messages = withThreadCacheMarkers(request.messages, Array.isArray(kept) ? kept : []);
      const systemMessage = withSystemCacheMarker(request.systemMessage, staticBlock);
      const next = {
        ...request,
        ...(messages !== request.messages ? { messages: messages as BaseMessage[] } : {}),
        ...(systemMessage ? { systemMessage } : {}),
      };
      return asModelCallResult(await handler(next), "prompt cache");
    },
  }) as unknown as AgentMiddleware;
}
