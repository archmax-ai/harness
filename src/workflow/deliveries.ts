/**
 * Deliveries a running turn takes: what a host holds for a session whose turn
 * is under way (`createAgent({ deliveries })`), pulled before a model call and
 * applied the way a delivery into a park is. The host owns what is pending; the
 * runtime holds no queue.
 */
import { normalizeDelivery, type DeliverySource, type PendingDelivery } from "../sessions/resume.js";
import { deliveryUpdate, lastReplyCallsTools, type ParkContext } from "./parks.js";
import { readWorkflowState, type TrailStep, type WorkflowUpdate } from "./state.js";

export interface DeliveryContext extends ParkContext {
  /** Where pending deliveries come from; absent, a turn takes none. */
  deliveries?: DeliverySource;
}

/** Whether the host numbered what it handed over: a positive whole number is the one thing the mark can hold. */
function isNumbered(value: unknown): value is PendingDelivery {
  const sequence = (value as PendingDelivery | null | undefined)?.sequence;
  return Number.isSafeInteger(sequence) && (sequence as number) > 0;
}

/**
 * Ask the host what is pending for the session and fold it into one update, or
 * `undefined` when nothing new arrived. Deliveries are applied in sequence
 * order, each exactly once: one numbered at or below the session's
 * `deliveredThrough` has been applied and is skipped. The last delivery's
 * trigger is the one in force afterwards.
 *
 * Nothing is taken while the last reply still has tool calls to answer, so an
 * arrival never lands between a call and its result. A source that throws is
 * reported and read as empty: a host's failure to answer is not the turn's. A
 * delivery `deliver()` would refuse is reported and counted as taken, since it
 * would be refused the same way each time; an update that carries no message
 * applied none.
 */
export async function takeDeliveries(
  ctx: DeliveryContext,
  state: unknown,
  runtime: unknown,
): Promise<WorkflowUpdate | undefined> {
  if (!ctx.deliveries) return undefined;
  const messages = (state as { messages?: unknown[] } | undefined)?.messages ?? [];
  if (lastReplyCallsTools(messages)) return undefined;

  const sessionId = ctx.sessionIdOf(runtime);
  const warn = (message: string): void => ctx.emit({ type: "warning", scope: "workflow", message });
  let pending: unknown;
  try {
    pending = await ctx.deliveries.take(sessionId);
  } catch (err) {
    warn(`Pending deliveries could not be taken: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }

  const through = readWorkflowState(state).deliveredThrough ?? 0;
  const fresh = (Array.isArray(pending) ? pending : [])
    .filter(isNumbered)
    .filter((delivery) => delivery.sequence > through)
    .sort((a, b) => a.sequence - b.sequence);

  const taken: WorkflowUpdate = {};
  let last = through;
  for (const pendingDelivery of fresh) {
    // The host numbered one delivery twice: the first stands.
    if (pendingDelivery.sequence === last) continue;
    last = pendingDelivery.sequence;
    let delivery: PendingDelivery;
    try {
      delivery = { ...normalizeDelivery(sessionId, pendingDelivery), sequence: last };
    } catch (err) {
      warn(`Pending delivery ${last} was not applied: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const arrived = deliveryUpdate(ctx, state, runtime, delivery, "turn");
    taken.messages = [...(taken.messages ?? []), ...(arrived.messages ?? [])];
    // A later delivery's seed of the same name replaces an earlier one's, as two deliveries in a row would.
    taken.variables = { ...taken.variables, ...arrived.variables };
    taken.auditTrail = [...(taken.auditTrail ?? []), ...((arrived.auditTrail ?? []) as TrailStep[])];
    taken.trigger = arrived.trigger;
  }
  return last === through ? undefined : { ...taken, deliveredThrough: last };
}
