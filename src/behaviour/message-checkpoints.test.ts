/**
 * `messageCheckpoints`: what a session's raw checkpoint carries. A host whose
 * checkpoint store keeps only the newest checkpoint, or that reads a checkpoint
 * without the graph, needs every checkpoint to hold the whole message list.
 * Deep Agents' own channel writes it only at a snapshot.
 */
import { MemorySaver } from "@langchain/langgraph";
import { afterEach, describe, expect, it } from "vitest";
import { wholeMessagesField } from "../core/deepagents.js";
import { createAgent, createMemorySessionStore } from "../index.js";
import {
  AGENTS_MD,
  advanceTo,
  assemble,
  cleanupWorkspaces,
  linearSpec,
  makeWorkspace,
  ScriptedModel,
  turn,
  workspaceWith,
} from "./support.js";

afterEach(cleanupWorkspaces);

/** The message list the session's newest raw checkpoint carries, or `undefined` when it carries none. */
async function checkpointedMessages(saver: MemorySaver, sessionId: string): Promise<unknown[] | undefined> {
  const tuple = await saver.getTuple({ configurable: { thread_id: sessionId, checkpoint_ns: "" } });
  const messages = tuple?.checkpoint.channel_values?.messages;
  return Array.isArray(messages) ? messages : undefined;
}

describe("messageCheckpoints", () => {
  it("whole: every checkpoint of a governed session carries the whole message list", async () => {
    const checkpointer = new MemorySaver();
    const { agent } = await assemble(workspaceWith(linearSpec()), {
      turns: [advanceTo("done"), { reply: "finished" }],
      params: { checkpointer, messageCheckpoints: "whole" },
    });
    const outcome = await agent.workflow.send("s1", { message: "go" });
    expect(outcome.kind).toBe("completed");

    const stored = await checkpointedMessages(checkpointer, "s1");
    expect(stored).toBeDefined();
    expect(stored!.length).toBe(await agent.sessions.messageCount("s1"));
    expect(stored!.length).toBeGreaterThan(2);
  });

  it("whole: a second turn's checkpoint still carries the first turn's messages", async () => {
    const checkpointer = new MemorySaver();
    const { agent, model } = await assemble(
      workspaceWith({
        runtime: { engine: "archmax-harness", version: "3" },
        states: { start: { triggers: { manual: null } } },
      }),
      { turns: [{ reply: "first answer" }], params: { checkpointer, messageCheckpoints: "whole" } },
    );
    await agent.workflow.send("s1", { message: "one" });
    const afterFirst = (await checkpointedMessages(checkpointer, "s1"))!.length;
    model.enqueue({ reply: "second answer" });
    await agent.workflow.send("s1", { message: "two" });

    const stored = (await checkpointedMessages(checkpointer, "s1"))!;
    expect(stored.length).toBeGreaterThan(afterFirst);
    expect(stored.length).toBe(await agent.sessions.messageCount("s1"));
  });

  it("whole: a plain session's checkpoint carries the whole message list", async () => {
    const checkpointer = new MemorySaver();
    const agent = await createAgent({
      workflow: false,
      model: new ScriptedModel([{ reply: "hello" }]) as never,
      onEvent: () => {},
      checkpointer,
      messageCheckpoints: "whole",
      workspace: { rootDir: makeWorkspace({ "AGENTS.md": AGENTS_MD }), sessionStore: createMemorySessionStore() },
    });
    const result = await turn(agent, "p1", "hi");

    const stored = await checkpointedMessages(checkpointer, "p1");
    expect(stored).toBeDefined();
    expect(stored!.length).toBe(result.messages.length);
  });

  it("whole: the session's first message goes through the channel's reducer, so nothing writes it twice", async () => {
    const checkpointer = new MemorySaver();
    const agent = await createAgent({
      workflow: false,
      model: new ScriptedModel([{ reply: "hello" }]) as never,
      onEvent: () => {},
      checkpointer,
      messageCheckpoints: "whole",
      workspace: { rootDir: makeWorkspace({ "AGENTS.md": AGENTS_MD }), sessionStore: createMemorySessionStore() },
    });
    await turn(agent, "p1", "hi");

    // A reducer channel takes its first write as it comes unless it starts from a
    // value of its own. Taken raw, the input would sit in the list without an id,
    // and the first hook to hand the state back would append it a second time.
    // Deep Agents reads that starting value off the field, so the field carries it.
    expect(wholeMessagesField().parse(undefined)).toEqual([]);
    for await (const tuple of checkpointer.list({ configurable: { thread_id: "p1" } })) {
      const messages = (tuple.checkpoint.channel_values?.messages ?? []) as Array<{ id?: unknown }>;
      for (const message of messages) expect(typeof message.id).toBe("string");
    }
    expect(await agent.sessions.messageCount("p1")).toBe(2);
  });

  it("delta, the default: the session's messages are read through the graph, not from the raw checkpoint", async () => {
    const checkpointer = new MemorySaver();
    const { agent } = await assemble(workspaceWith(linearSpec()), {
      turns: [advanceTo("done"), { reply: "finished" }],
      params: { checkpointer },
    });
    await agent.workflow.send("s1", { message: "go" });

    // Deep Agents keeps `messages` in a delta channel: a checkpoint between two
    // snapshots carries none, which is the case `whole` exists for.
    expect(await checkpointedMessages(checkpointer, "s1")).toBeUndefined();
    expect(await agent.sessions.messageCount("s1")).toBeGreaterThan(2);
  });
});
