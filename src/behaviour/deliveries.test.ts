/**
 * Deliveries a running turn takes (`createAgent({ deliveries })`): what a host
 * holds for a session whose agent is working, pulled before a model call and
 * applied as a delivery into a park is, each one once.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  createMemorySessionStore,
  isRuntimeNote,
  runtimeNoteKind,
  workflowToolName,
  type DeliverySource,
  type PendingDelivery,
} from "../index.js";
import {
  AGENTS_MD,
  advanceTo,
  assemble,
  cleanupWorkspaces,
  eventsOf,
  makeWorkspace,
  ScriptedModel,
  workspaceWith,
  type ScriptedTurn,
} from "./support.js";

afterEach(cleanupWorkspaces);

const RUNTIME = { engine: "archmax-harness", version: "3" };

/** One agent state that answers its mailbox and may hand over to `done`. */
const INBOX = {
  runtime: RUNTIME,
  states: {
    inbox: {
      triggers: { manual: null, email: null },
      tools: { allow: ["write_file"] },
      transitions: [{ to: "done", description: "Nothing is left to do." }],
    },
    done: {},
  },
};

const note = (file: string): ScriptedTurn => ({ tool: "write_file", args: { file_path: `scratchpad/${file}`, content: "x" } });

const email = (sequence: number, extra: Partial<PendingDelivery> = {}): PendingDelivery => ({
  sequence,
  trigger: { id: "email" },
  variables: { subject: `mail ${sequence}` },
  ...extra,
});

/**
 * A host's side of the contract: `pending` is what it holds, `take` hands all of
 * it over every time (a host removes a delivery only once it knows it was applied).
 */
function hostWith(pending: PendingDelivery[] = []) {
  const asked: string[] = [];
  const source: DeliverySource = {
    take: async (sessionId) => {
      asked.push(sessionId);
      return [...pending];
    },
  };
  return { pending, asked, source };
}

/** The `[event]` notes a transcript carries, in order. */
function eventNotes(messages: unknown[]): string[] {
  return messages
    .filter((m) => isRuntimeNote(m) && runtimeNoteKind(m) === "event")
    .filter((m) => (m as { getType?: () => string }).getType?.() === "tool")
    .map((m) => String((m as { content?: unknown }).content));
}

describe("a delivery a running turn takes", () => {
  it("is in the transcript before the next model call, with its variables locked and its trigger in force", async () => {
    const host = hostWith();
    const model = new ScriptedModel([note("a.md"), { reply: "answered both" }]);
    const { agent, events } = await assemble(workspaceWith(INBOX), { model, params: { deliveries: host.source } });
    // Nothing waits when the turn opens; the mail arrives while the first tool call runs.
    const taking = host.source.take;
    host.source.take = async (sessionId) => {
      const answer = await taking(sessionId);
      if (host.asked.length === 1) host.pending.push(email(1, { message: "Where is ORD-1?" }));
      return answer;
    };

    const outcome = await agent.workflow.send("s1", { message: "start" });

    expect(host.asked).toEqual(["s1", "s1", "s1"]);
    expect(model.calls).toHaveLength(2);
    // The second call read the arrival and the person's message that came with it.
    expect(model.calls[1]!.toolAnswers.map((a) => a.content).join("\n")).toMatch(
      /\[event\] 'email' arrived while you were working in 'inbox': subject="mail 1"/,
    );
    expect(model.calls[1]!.humanTexts).toEqual(["start", "Where is ORD-1?"]);
    expect(eventsOf(events, "delivered")).toMatchObject([
      { state: "inbox", trigger: "email", to: "inbox", sessionId: "s1", during: "turn", sequence: 1 },
    ]);
    expect(outcome).toMatchObject({ kind: "completed", status: "completed", reply: "answered both", deliveredThrough: 1 });
    expect(outcome.variables.subject).toEqual({ value: "mail 1", locked: true });
    expect(outcome.variables.trigger).toEqual({ value: "email", locked: true });
    expect(outcome.auditTrail.filter((step) => step.kind === "trigger")).toMatchObject([
      { to: "inbox", reason: "manual" },
      { to: "inbox", reason: "email" },
    ]);
    expect((await agent.sessions.get("s1"))?.deliveredThrough).toBe(1);
  });

  it("applies several at once in the host's order, one note and one event each", async () => {
    const host = hostWith([email(3), email(1), email(2)]);
    const { agent, events, model } = await assemble(workspaceWith(INBOX), {
      turns: [{ reply: "read all three" }],
      params: { deliveries: host.source },
    });

    const outcome = await agent.workflow.send("s1", { message: "start" });

    expect(eventsOf(events, "delivered").map((e) => [e.sequence, e.during])).toEqual([
      [1, "turn"],
      [2, "turn"],
      [3, "turn"],
    ]);
    expect(eventNotes(outcome.messages)).toHaveLength(3);
    expect(eventNotes(outcome.messages)[2]).toContain('subject="mail 3"');
    // A later delivery's variable of the same name stands.
    expect(outcome.variables.subject?.value).toBe("mail 3");
    expect(outcome.deliveredThrough).toBe(3);
    // Taken before the first call: one model call read all of it.
    expect(model.calls).toHaveLength(1);
  });

  it("applies each number once, also in another process", async () => {
    const store = createMemorySessionStore();
    const root = workspaceWith(INBOX);
    const host = hostWith([email(1), email(1, { variables: { subject: "numbered twice" } })]);
    const first = await assemble(root, {
      store,
      turns: [note("a.md"), { reply: "one" }],
      params: { deliveries: host.source },
    });
    await first.agent.workflow.send("s1", { message: "start" });
    expect(eventsOf(first.events, "delivered")).toHaveLength(1);
    expect((await first.agent.sessions.get("s1"))?.variables?.subject?.value).toBe("mail 1");

    // The host never learned the first was applied and hands it over again, with a new one.
    host.pending.push(email(2));
    const second = await assemble(root, { store, turns: [{ reply: "two" }], params: { deliveries: host.source } });
    const outcome = await second.agent.workflow.send("s1", { message: "again" });

    expect(eventsOf(second.events, "delivered").map((e) => e.sequence)).toEqual([2]);
    expect(eventNotes(outcome.messages)).toHaveLength(2);
    expect(outcome.deliveredThrough).toBe(2);
  });

  it("continues a turn that was about to complete", async () => {
    const host = hostWith();
    const model = new ScriptedModel([{ reply: "nothing to do" }, { reply: "answered the mail" }]);
    const { agent, events } = await assemble(workspaceWith(INBOX), { model, params: { deliveries: host.source } });
    // The mail arrives while the model writes what would have been its last reply.
    const taking = host.source.take;
    host.source.take = async (sessionId) => {
      const answer = await taking(sessionId);
      if (host.asked.length === 1) host.pending.push(email(1));
      return answer;
    };

    const outcome = await agent.workflow.send("s1", { message: "start" });

    expect(model.calls).toHaveLength(2);
    expect(outcome).toMatchObject({ kind: "completed", status: "completed", deliveredThrough: 1 });
    // One turn, and its reply is everything the agent said in it.
    expect(outcome.reply).toBe("nothing to do\n\nanswered the mail");
    expect(eventsOf(events, "state-leave")).toHaveLength(1);
  });

  it("names a long value instead of carrying it", async () => {
    const body = "x".repeat(2_000);
    const host = hostWith([email(1, { variables: { subject: "short", body } })]);
    const { agent } = await assemble(workspaceWith(INBOX), {
      turns: [{ reply: "ok" }],
      params: { deliveries: host.source },
    });

    const outcome = await agent.workflow.send("s1", { message: "start" });

    const [text] = eventNotes(outcome.messages);
    expect(text).toContain('subject="short"');
    expect(text).toContain("body (2002 characters; read it with archmax_get_variables)");
    expect(text).not.toContain(body);
    expect(outcome.variables.body?.value).toBe(body);
  });

  it("reports a host that fails to answer and goes on", async () => {
    const { agent, events } = await assemble(workspaceWith(INBOX), {
      turns: [{ reply: "done regardless" }],
      params: {
        deliveries: {
          take: async () => {
            throw new Error("broker unreachable");
          },
        },
      },
    });

    const outcome = await agent.workflow.send("s1", { message: "start" });

    expect(outcome).toMatchObject({ status: "completed", reply: "done regardless" });
    expect(outcome.deliveredThrough).toBeUndefined();
    expect(eventsOf(events, "warning").map((e) => e.message)).toContainEqual(
      "Pending deliveries could not be taken: broker unreachable",
    );
  });

  it("reports a delivery it cannot apply, counts it as taken and applies the rest", async () => {
    const host = hostWith([
      email(1, { trigger: { id: " " } }),
      email(2, { variables: { "Bad-Name": 1 } }),
      email(3),
      { trigger: { id: "email" } } as PendingDelivery,
    ]);
    const { agent, events } = await assemble(workspaceWith(INBOX), {
      turns: [{ reply: "ok" }],
      params: { deliveries: host.source },
    });

    const outcome = await agent.workflow.send("s1", { message: "start" });

    expect(eventsOf(events, "delivered").map((e) => e.sequence)).toEqual([3]);
    const warnings = eventsOf(events, "warning").map((e) => e.message);
    expect(warnings.some((w) => /^Pending delivery 1 was not applied: A trigger id is required/.test(w))).toBe(true);
    expect(warnings.some((w) => /^Pending delivery 2 was not applied: .*Bad-Name/.test(w))).toBe(true);
    expect(outcome.deliveredThrough).toBe(3);
  });

  it("completes a turn whose only pending deliveries were refused, keeping the mark", async () => {
    const host = hostWith([email(4, { trigger: { id: "" } })]);
    const { agent, model } = await assemble(workspaceWith(INBOX), {
      turns: [{ reply: "ok" }],
      params: { deliveries: host.source },
    });

    const outcome = await agent.workflow.send("s1", { message: "start" });

    expect(model.calls).toHaveLength(1);
    expect(outcome).toMatchObject({ status: "completed", reply: "ok", deliveredThrough: 4 });
  });
});

describe("where a turn takes none", () => {
  it("asks nothing in a code state or a grader state, and nothing after a terminal one completed", async () => {
    const spec = {
      runtime: RUNTIME,
      states: {
        screen: {
          type: "code",
          script: "scripts/screen.js",
          triggers: { manual: null },
          transitions: [{ to: "judge", description: "Screened." }],
        },
        judge: {
          type: "grader",
          instructions: "Pick the edge.",
          transitions: [{ to: "close", description: "Always." }],
        },
        close: { type: "code", script: "scripts/close.js" },
      },
    };
    const root = workspaceWith(spec, {
      "workflows/w/scripts/screen.js":
        `/** Screens. */\nexport default async function ({ tools }) {\n` +
        `  await tools.archmax_advance({ to: "judge", reason: "screened" });\n}\n`,
      "workflows/w/scripts/close.js": `/** Closes. */\nexport default async function () {}\n`,
    });
    const host = hostWith([email(1)]);
    const { agent, events } = await assemble(root, {
      graderModel: new ScriptedModel([advanceTo("close", "always")]),
      params: { deliveries: host.source },
    });

    const outcome = await agent.workflow.send("s1", { message: "start" });

    expect(outcome).toMatchObject({ kind: "completed", state: "close" });
    expect(host.asked).toEqual([]);
    expect(eventsOf(events, "delivered")).toEqual([]);
  });

  it("asks nothing for a reply-only turn at a human state", async () => {
    const spec = {
      runtime: RUNTIME,
      states: {
        work: { triggers: { manual: null }, transitions: [{ to: "review", description: "Hand over." }] },
        review: {
          type: "human",
          title: "Review",
          transitions: [{ to: "approved", type: "approve", description: "Fine." }],
        },
        approved: {},
      },
    };
    const host = hostWith();
    const { agent, model, events } = await assemble(workspaceWith(spec), {
      turns: [advanceTo("review", "ready")],
      params: { deliveries: host.source },
    });
    await agent.workflow.send("s1", { message: "start" });
    const before = host.asked.length;
    host.pending.push(email(1));
    model.enqueue({ reply: "It is with a reviewer." });

    const outcome = await agent.workflow.reply("s1", "any news?");

    expect(outcome.reply).toBe("It is with a reviewer.");
    expect(host.asked.length).toBe(before);
    expect(eventsOf(events, "delivered")).toEqual([]);
  });

  it("asks for the calling session only, never for a child's", async () => {
    const child = workflowToolName("enrich");
    const root = makeWorkspace({
      "AGENTS.md": AGENTS_MD,
      "workflows/w/workflow.yaml": {
        runtime: RUNTIME,
        states: { start: { triggers: { manual: null }, tools: { allow: [child] } } },
      },
      "workflows/enrich/workflow.yaml": {
        runtime: RUNTIME,
        states: { work: { triggers: { manual: { requires: ["order_id"] } } } },
      },
    });
    const host = hostWith();
    const { agent } = await assemble(root, {
      turns: [
        { tool: child, args: { order_id: "ORD-7" } },
        // The child's two model calls, then the caller's last.
        note("child.md"),
        { reply: "child done" },
        { reply: "parent done" },
      ],
      params: { deliveries: host.source },
    });

    await agent.workflow.send("s1", { message: "start" });

    expect(new Set(host.asked)).toEqual(new Set(["s1"]));
  });

  it("spends none of the park budget", async () => {
    const host = hostWith([email(1), email(2)]);
    const spec = { ...INBOX, states: { ...INBOX.states, inbox: { ...INBOX.states.inbox, budget: { maxParks: 1 } } } };
    const { agent } = await assemble(workspaceWith(spec), {
      turns: [{ tool: "archmax_wait", args: { reason: "resting" } }],
      params: { deliveries: host.source },
    });

    const outcome = await agent.workflow.send("s1", { message: "start" });

    expect(outcome).toMatchObject({ kind: "parked", status: "awaiting_input", deliveredThrough: 2 });
  });

  it("behaves as before without a source", async () => {
    const { agent, events } = await assemble(workspaceWith(INBOX), { turns: [{ reply: "ok" }] });
    const outcome = await agent.workflow.send("s1", { message: "start" });
    expect(outcome).toMatchObject({ status: "completed", reply: "ok" });
    expect(outcome.deliveredThrough).toBeUndefined();
    expect(eventsOf(events, "delivered")).toEqual([]);
  });
});

describe("a delivery into a park", () => {
  it("says it resumed a park, and the resumed turn takes what the host still holds before it completes", async () => {
    const host = hostWith();
    const { agent, events, model } = await assemble(workspaceWith(INBOX), {
      turns: [{ tool: "archmax_wait", args: { reason: "resting" } }],
      params: { deliveries: host.source },
    });
    await agent.workflow.send("s1", { message: "start" });
    host.pending.push(email(1));
    model.enqueue({ reply: "awake" }, { reply: "read the mail" });

    const outcome = await agent.workflow.deliver("s1", { trigger: { id: "manual" }, variables: { woke: true } });

    expect(eventsOf(events, "delivered").map((e) => [e.trigger, e.during, e.sequence])).toEqual([
      ["manual", "park", undefined],
      ["email", "turn", 1],
    ]);
    expect(eventNotes(outcome.messages)[0]).toContain("arrived while the run waited in 'inbox'");
    expect(outcome.reply).toBe("awake\n\nread the mail");
    expect(outcome.variables.trigger?.value).toBe("email");
  });
});
