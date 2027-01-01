/**
 * The meter for model calls the runtime does not make itself.
 *
 * A state's own model call is accounted from the message it returns, by the
 * hook that follows it. Other calls are made around it by code the runtime does
 * not own, and their answers never become a message of the session: Deep
 * Agents' summary of the older conversation is the one every session can make,
 * and a host's middleware or tool may make its own. LangChain reports every
 * chat-model call of a run to the run's callbacks, whoever makes it, so that is
 * where these are read: one handler on the session's turn. It passes by the
 * calls the runtime accounts for itself ({@link accountedCall}) and keeps the
 * rest until the session's next model step, or the end of its turn, reports
 * them ({@link UsageMeter.take}).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import type { LLMResult } from "@langchain/core/outputs";
import { mergeConfigs, type RunnableConfig } from "@langchain/core/runnables";
import { currentEventContext } from "./events.js";
import { extractUsage, summarizeUsage, type PricingTable, type UsageSummary } from "./usage.js";

/** The handler's name: what a child session's caller tells its own meter from the child's by. */
export const USAGE_METER_NAME = "ArchmaxUsageMeter";

/** One call the meter read: what it consumed, priced where its model is, and the model and declared connection it ran on. */
export interface MeteredCall {
  usage: UsageSummary;
  model?: string;
  connection?: string;
}

const accounted = new AsyncLocalStorage<true>();

/**
 * Run a model call whose caller accounts for it from the message it returns.
 * The meter passes such a call by, so it is counted once.
 */
export function accountedCall<T>(fn: () => T): T {
  return accounted.run(true, fn);
}

export class UsageMeter extends BaseCallbackHandler {
  name = USAGE_METER_NAME;
  // In line with the call, never on LangChain's background queue: the session
  // and the mark of an accounted call are read from the call's own context.
  override awaitHandlers = true;

  readonly #pricing: PricingTable | undefined;
  readonly #modelId: string | undefined;
  readonly #connection: string | undefined;
  readonly #pending = new Map<string, MeteredCall[]>();

  /** `modelId` prices a call whose answer names no model: the model the composition runs on, through `connection`. */
  constructor(opts: { pricing?: PricingTable; modelId?: string; connection?: string } = {}) {
    super();
    this.#pricing = opts.pricing;
    this.#modelId = opts.modelId;
    this.#connection = opts.connection;
  }

  /** One meter per composition: LangChain's copy of a handler would be a second one. */
  override copy(): this {
    return this;
  }

  override handleLLMEnd(output: LLMResult): void {
    if (accounted.getStore()) return;
    const sessionId = currentEventContext()?.sessionId;
    if (!sessionId) return;
    for (const generation of output.generations.flat()) {
      const extracted = extractUsage((generation as { message?: unknown }).message);
      if (!extracted) continue;
      const model = extracted.model ?? this.#modelId;
      const calls = this.#pending.get(sessionId) ?? [];
      calls.push({
        usage: summarizeUsage(extracted.usage, this.#pricing, model),
        ...(model ? { model } : {}),
        ...(this.#connection ? { connection: this.#connection } : {}),
      });
      this.#pending.set(sessionId, calls);
    }
  }

  /** The calls read for a session since they were last taken, oldest first. */
  take(sessionId: string): MeteredCall[] {
    const calls = this.#pending.get(sessionId) ?? [];
    this.#pending.delete(sessionId);
    return calls;
  }

  /** `config` with this meter among its callbacks, once however often a turn is entered through it. */
  attach(config: RunnableConfig | undefined): RunnableConfig {
    const callbacks = config?.callbacks;
    const handlers = Array.isArray(callbacks) ? callbacks : (callbacks?.handlers ?? []);
    if (handlers.includes(this)) return config ?? {};
    return mergeConfigs(config, { callbacks: [this] });
  }
}
