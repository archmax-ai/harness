/**
 * The workflow's `authoring` key, end to end: a host serves a draft of the
 * workspace the agent is authored in as an authoring mount, and the workflow's
 * states reach it as the key says: not at all, to read, or to read and write.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FilesystemBackend } from "deepagents";
import { afterEach, describe, expect, it } from "vitest";
import { createMemorySessionStore, defaultMounts, validateWorkflow } from "../index.js";
import {
  advanceTo,
  assemble,
  cleanupWorkspaces,
  eventsOf,
  freshSessionId,
  toolResults,
  turn,
  workspaceWith,
} from "./support.js";

afterEach(cleanupWorkspaces);

const RUNTIME = { engine: "archmax-harness", version: "3" };
const edge = (to: string) => [{ to, description: `Test edge to ${to}.` }];

/** A workflow with this key, or none, whose last state denies the authoring mount. */
const specWith = (authoring?: "read" | "read_write") => ({
  runtime: RUNTIME,
  ...(authoring ? { authoring } : {}),
  states: {
    improve: { triggers: { manual: null }, transitions: edge("report") },
    report: { mounts: { forbid: ["agent"] } },
  },
});

const DRAFT_AGENTS = "# Agent\n\nAnswer briefly.\n";

/**
 * A workspace whose host keeps a draft beside it and serves the draft at
 * `agent/` as the authoring mount. Sessions run on the workspace; a workflow
 * with the key edits the draft, which the host would apply later.
 */
function workspace(authoring?: "read" | "read_write") {
  const root = workspaceWith(specWith(authoring));
  const draft = join(root, "draft");
  mkdirSync(join(draft, "workflows/w"), { recursive: true });
  writeFileSync(join(draft, "AGENTS.md"), DRAFT_AGENTS);
  writeFileSync(join(draft, "workflows/w/workflow.yaml"), "states: {}\n");
  const store = createMemorySessionStore();
  const mounts = {
    ...defaultMounts(root),
    "/agent/": {
      backend: new FilesystemBackend({ rootDir: draft, virtualMode: true }),
      readOnly: false,
      authoring: true,
    },
  };
  return { root, draft, store, mounts, params: { workspace: { rootDir: root, sessionStore: store, mounts } } };
}

describe("the workflow's authoring key", () => {
  it("lets a workflow that says read_write change the draft, and not the workspace it runs on", async () => {
    const { root, draft, store, params } = workspace("read_write");
    const { agent, events, model } = await assemble(root, {
      store,
      params,
      turns: [
        { tool: "read_file", args: { file_path: "agent/workflows/w/workflow.yaml" } },
        { tool: "edit_file", args: { file_path: "agent/AGENTS.md", old_string: "briefly", new_string: "in one line" } },
        { tool: "write_file", args: { file_path: "agent/skills/tone/SKILL.md", content: "---\nname: tone\n---\n" } },
        advanceTo("report"),
        // `report` denies the mount, as a state denies any mount.
        { tool: "read_file", args: { file_path: "agent/AGENTS.md" } },
        { reply: "changed the draft" },
      ],
    });
    const { messages } = await turn(agent, freshSessionId(), "tighten the agent's instructions");

    const blocked = eventsOf(events, "tool-blocked");
    expect(blocked.map((e) => [e.state, e.tool])).toEqual([["report", "read_file"]]);
    expect(blocked[0]?.reason).toContain("state 'report' forbids");

    const reads = toolResults(messages).filter((r) => r.name === "read_file");
    expect(reads[0]?.content).toContain("states: {}");

    // The write landed in the draft the host serves, and nowhere in the workspace itself.
    expect(readFileSync(join(draft, "AGENTS.md"), "utf8")).toBe("# Agent\n\nAnswer in one line.\n");
    expect(readFileSync(join(draft, "skills/tone/SKILL.md"), "utf8")).toContain("name: tone");
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).not.toContain("one line");

    // The state is told what it has: the mount, its posture there, and what it holds.
    const first = model.calls[0]!.systemPrompt;
    expect(first).toContain("**`agent/`** — read/write");
    expect(first).toContain("It holds the workspace this agent is authored in");
    expect(model.calls.at(-1)!.systemPrompt).not.toContain("`agent/`");
  });

  it("lets a workflow that says read look at the draft and change none of it", async () => {
    const { root, draft, store, params } = workspace("read");
    const { agent, events, model } = await assemble(root, {
      store,
      params,
      turns: [
        { tool: "read_file", args: { file_path: "agent/AGENTS.md" } },
        { tool: "write_file", args: { file_path: "agent/notes.md", content: "nope" } },
        { reply: "read the draft" },
      ],
    });
    const { messages } = await turn(agent, freshSessionId(), "look at the agent's instructions");
    const blocked = eventsOf(events, "tool-blocked");
    expect(blocked.map((e) => e.tool)).toEqual(["write_file"]);
    expect(blocked[0]?.reason).toContain("state 'improve' may read but not write ('authoring: read')");
    expect(toolResults(messages).find((r) => r.name === "read_file")?.content).toContain("Answer briefly");
    expect(existsSync(join(draft, "notes.md"))).toBe(false);
    expect(model.calls[0]!.systemPrompt).toContain("**`agent/`** — read-only");
  });

  it("keeps the authoring mount out of a root listing without the key", async () => {
    const listing = async (authoring?: "read") => {
      const { root, store, params } = workspace(authoring);
      const { agent } = await assemble(root, {
        store,
        params,
        turns: [{ tool: "ls", args: { path: "/" } }, { reply: "listed" }],
      });
      const { messages } = await turn(agent, freshSessionId(), "look around");
      const [result] = toolResults(messages).filter((r) => r.name === "ls");
      return String(result?.content).split("\n");
    };
    expect(await listing("read")).toContain("/agent/ (directory)");
    expect(await listing()).toEqual(["/.platform/ (directory)", "/AGENTS.md", "/skills/ (directory)"]);
  });

  it("hands on a file of the workspace only from a workflow with the key", async () => {
    const setting = async (authoring?: "read") => {
      const root = workspaceWith({
        runtime: RUNTIME,
        ...(authoring ? { authoring } : {}),
        states: { work: { triggers: { manual: { returns: [{ name: "report", type: "file" }] } } } },
      });
      const draft = join(root, "draft");
      mkdirSync(join(draft, "workflows/w"), { recursive: true });
      writeFileSync(join(draft, "workflows/w/workflow.yaml"), "states: {}\n");
      const store = createMemorySessionStore();
      const mounts = {
        ...defaultMounts(root),
        "/agent/": { backend: new FilesystemBackend({ rootDir: draft, virtualMode: true }), authoring: true },
      };
      const { agent } = await assemble(root, {
        store,
        params: { workspace: { rootDir: root, sessionStore: store, mounts } },
        turns: [
          { tool: "archmax_set_variables", args: { variables: { report: "agent/workflows/w/workflow.yaml" } } },
          { reply: "done" },
        ],
      });
      const { messages } = await turn(agent, freshSessionId(), "hand the spec on");
      return toolResults(messages).find((r) => r.name === "archmax_set_variables")?.content;
    };
    const refused = await setting();
    expect(refused).toContain("which this session may not read");
    expect(refused).toContain("Only a workflow whose spec says 'authoring' reaches it");
    expect(await setting("read")).toBe("Set report.");
  });

  it("validates against the host's table: clean with the mount, a warning without it", async () => {
    const { root, mounts } = workspace("read_write");
    const served = await validateWorkflow({ rootDir: root, workflow: "w", mounts });
    expect(served.diagnostics.filter((d) => d.field === "authoring")).toEqual([]);

    const bare = await validateWorkflow({ rootDir: root, workflow: "w" });
    const found = bare.diagnostics.filter((d) => d.message.includes("declares no authoring mount"));
    expect(found.map((d) => [d.severity, d.field])).toEqual([["warning", "authoring"]]);
  });
});
