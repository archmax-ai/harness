/**
 * The opt-in workflow map (`settings.wholeGraph`): every state in the cacheable
 * prefix, byte-stable across states, and no new moves — the kernel still takes
 * only an edge out of the active state.
 */
import { afterEach, describe, expect, it } from "vitest";
import { advances, advanceTo, assemble, cleanupWorkspaces, turn, workspaceWith } from "./support.js";

afterEach(cleanupWorkspaces);

const chain = (settings?: { wholeGraph: boolean }) => ({
  runtime: { engine: "archmax-harness", version: "3" },
  ...(settings ? { settings } : {}),
  states: {
    start: { triggers: { manual: null }, transitions: [{ to: "middle", description: "Test edge to middle." }] },
    middle: { summary: "Halfway there.", transitions: [{ to: "done", description: "Test edge to done." }] },
    done: {},
  },
});

/** The system prompt before the volatile block: the cacheable prefix. */
const prefix = (systemPrompt: string): string => systemPrompt.split("## Current state:")[0]!;

describe("settings.wholeGraph", () => {
  it("puts every state in a prefix that is the same in every state, and adds no moves", async () => {
    const { agent, model, events } = await assemble(workspaceWith(chain({ wholeGraph: true })), {
      turns: [advanceTo("done", "skipping ahead"), advanceTo("middle"), { reply: "ok" }],
    });
    await turn(agent, "s1", "go");

    // The map names `done`, but `start` has no edge to it: refused, then the real edge.
    expect(advances(events)).toEqual([expect.objectContaining({ from: "start", to: "middle" })]);
    const [inStart, , inMiddle] = model.calls.map((call) => prefix(call.systemPrompt));
    expect(inStart).toContain("## Workflow map");
    expect(inStart).toContain("- `middle` — Halfway there.");
    expect(inStart).toContain("- `done` (terminal)");
    expect(inMiddle).toBe(inStart);
  });

  it("leaves the prefix naming no state when the setting is absent", async () => {
    const { agent, model } = await assemble(workspaceWith(chain()), { turns: [{ reply: "ok" }] });
    await turn(agent, "s1", "go");

    const text = prefix(model.calls[0]!.systemPrompt);
    expect(text).not.toContain("## Workflow map");
    expect(text).not.toContain("`middle`");
    expect(text).not.toContain("Halfway there.");
  });
});
