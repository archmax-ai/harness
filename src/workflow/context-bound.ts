/**
 * A workflow's context bound (`settings.context: { limit, keep }`).
 *
 * Summarisation is Deep Agents': its middleware bounds what a model call is
 * shown, and the bound is the two numbers it is given ({@link boundSummarization}).
 * That middleware never shortens what is stored. It records where its summary
 * ends and filters the list per call, so a session with no last turn stores a
 * conversation that only grows. Where a workflow declares a bound, the messages
 * a summary already covers leave the stored list when the session next takes
 * input ({@link dropSummarized}): a point of rest, where no model call is under
 * way and the last message before the input, which a turn's reply is read from,
 * is always one of those kept.
 */
import { RemoveMessage } from "@langchain/core/messages";
import { REMOVE_ALL_MESSAGES } from "@langchain/langgraph";
import { createSummarizationMiddleware, type BackendProtocolV2 } from "deepagents";
import type { AgentMiddleware } from "langchain";
import { z } from "zod";
import type { MachineContextSettings } from "../machine/types.js";
import { readWorkflowState, type WorkflowUpdate } from "./state.js";

/**
 * Old tool arguments are cut as Deep Agents cuts them for a model it knows no
 * size of: counted in messages, so the rule does not move with the model.
 */
const TRUNCATE_ARGS = {
  trigger: { type: "messages", value: 20 },
  keep: { type: "messages", value: 20 },
} as const;

/**
 * Deep Agents' own summarisation middleware, given the workflow's bound. It
 * carries the default's name, so Deep Agents puts it in the default's place.
 */
export function boundSummarization(bound: MachineContextSettings, backend: BackendProtocolV2): AgentMiddleware {
  return createSummarizationMiddleware({
    backend,
    trigger: { type: "tokens", value: bound.limit },
    keep: { type: "tokens", value: bound.keep },
    truncateArgsSettings: TRUNCATE_ARGS,
  }) as AgentMiddleware;
}

/** The record Deep Agents' summarisation keeps in state: where its summary ends in the stored list. */
interface SummarizationEvent {
  cutoffIndex: number;
}

/** The state key Deep Agents' summarisation middleware owns. Pinned in `upstream-additions.test.ts`. */
const SUMMARIZATION_EVENT = "_summarizationEvent";

/**
 * Deep Agents' record, as a middleware that drops has to name it: a hook is
 * handed only the state its own middleware's schema declares. The channel stays
 * Deep Agents' own, which is declared first.
 */
export const summarizationStateFields = {
  [SUMMARIZATION_EVENT]: z.custom<SummarizationEvent>().nullable().optional(),
};

/**
 * The update that drops what a summary already covers from the stored
 * conversation, or `undefined` when the workflow declares no bound or nothing
 * was summarised since the last drop. The list is replaced by the messages from
 * the summary's cutoff on, and the cutoff is set to zero, which Deep Agents'
 * own arithmetic continues from. The summary stays where Deep Agents keeps it.
 */
export function dropSummarized(bound: MachineContextSettings | undefined, state: unknown): WorkflowUpdate | undefined {
  if (!bound) return undefined;
  const values = (state ?? {}) as Record<string, unknown>;
  const event = values[SUMMARIZATION_EVENT] as SummarizationEvent | null | undefined;
  const messages = Array.isArray(values.messages) ? values.messages : [];
  const cutoff = event?.cutoffIndex;
  if (!event || !Number.isSafeInteger(cutoff) || (cutoff as number) <= 0) return undefined;
  const dropped = Math.min(cutoff as number, messages.length);
  return {
    messages: [new RemoveMessage({ id: REMOVE_ALL_MESSAGES }), ...messages.slice(dropped)],
    [SUMMARIZATION_EVENT]: { ...event, cutoffIndex: 0 },
    droppedMessages: (readWorkflowState(state).droppedMessages ?? 0) + dropped,
  } as WorkflowUpdate;
}

/**
 * `update` with what a summary covers dropped from the stored conversation
 * first: what the update appends follows the messages that are kept.
 */
export function withStoredBound(
  bound: MachineContextSettings | undefined,
  state: unknown,
  update: WorkflowUpdate,
): WorkflowUpdate {
  const drop = dropSummarized(bound, state);
  return drop ? { ...update, ...drop, messages: [...(drop.messages ?? []), ...(update.messages ?? [])] } : update;
}
