/**
 * A state's `authoring` key, end to end: a host serves a draft of the workspace
 * the agent is authored in as an authoring mount, and each state reaches it as
 * its own key says: not at all, to read, or to read and write.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

const spec = {
  runtime: RUNTIME,
  states: {
    inspect: { triggers: { manual: null }, authoring: "read", transitions: edge("improve") },
    improve: { authoring: "read_write", transitions: edge("report") },
    report: {},
  },
};

const DRAFT_AGENTS = "# Agent\n\nAnswer briefly.\n";

/**
 * A workspace whose host keeps a draft beside it and serves the draft at
 * `agent/` as the authoring mount. Sessions run on the workspace; an authoring
 * state edits the draft, which the host would apply later.
 */
function workspace() {
  const root = workspaceWith(spec);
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

describe("a state's authoring key", () => {
  it("gives each state the access its own key names, and no more", async () => {
    const { root, draft, store, params } = workspace();
    const { agent, events, model } = await assemble(root, {
      store,
      params,
      turns: [
        // `inspect` says read: it reads the draft and may not change it.
        { tool: "read_file", args: { file_path: "agent/workflows/w/workflow.yaml" } },
        { tool: "write_file", args: { file_path: "agent/notes.md", content: "nope" } },
        advanceTo("improve"),
        // `improve` says read_write: the same file tools now write there.
        { tool: "edit_file", args: { file_path: "agent/AGENTS.md", old_string: "briefly", new_string: "in one line" } },
        { tool: "write_file", args: { file_path: "agent/skills/tone/SKILL.md", content: "---\nname: tone\n---\n" } },
        advanceTo("report"),
        // `report` carries no key: the mount is closed again.
        { tool: "read_file", args: { file_path: "agent/AGENTS.md" } },
        { reply: "changed the draft" },
      ],
    });
    const { messages } = await turn(agent, freshSessionId(), "tighten the agent's instructions");

    const blocked = eventsOf(events, "tool-blocked");
    expect(blocked.map((e) => [e.state, e.tool])).toEqual([
      ["inspect", "write_file"],
      ["report", "read_file"],
    ]);
    expect(blocked[0]?.reason).toContain("state 'inspect' may read but not write ('authoring: read')");
    expect(blocked[1]?.reason).toContain("only a state whose spec says 'authoring' reaches it");

    const reads = toolResults(messages).filter((r) => r.name === "read_file");
    expect(reads[0]?.content).toContain("states: {}");

    // The write landed in the draft the host serves, and nowhere in the workspace itself.
    expect(readFileSync(join(draft, "AGENTS.md"), "utf8")).toBe("# Agent\n\nAnswer in one line.\n");
    expect(readFileSync(join(draft, "skills/tone/SKILL.md"), "utf8")).toContain("name: tone");
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).not.toContain("one line");

    // Each state is told what it has: the mount, its posture there, and what it holds.
    const promptIn = (marker: string) =>
      model.calls.map((call) => call.systemPrompt).find((prompt) => prompt.includes(marker)) ?? "";
    expect(promptIn("read-only — read it freely")).toContain("**`agent/`** — read-only");
    expect(promptIn("**`agent/`** — read/write")).toContain(
      "It holds the workspace this agent is authored in",
    );
    const last = model.calls.at(-1)!.systemPrompt;
    expect(last).not.toContain("`agent/`");
  });

  it("keeps the authoring mount out of a root listing in a state without the key", async () => {
    const { root, store, params } = workspace();
    const { agent } = await assemble(root, {
      store,
      params,
      turns: [
        { tool: "ls", args: { path: "/" } },
        advanceTo("improve"),
        advanceTo("report"),
        { tool: "ls", args: { path: "/" } },
        { reply: "listed" },
      ],
    });
    const { messages } = await turn(agent, freshSessionId(), "look around");
    const [withKey, withoutKey] = toolResults(messages).filter((r) => r.name === "ls");
    const entries = (content: unknown) => String(content).split("\n");
    expect(entries(withKey?.content)).toContain("/agent/ (directory)");
    expect(entries(withoutKey?.content)).toEqual(["/.platform/ (directory)", "/AGENTS.md", "/skills/ (directory)"]);
  });

  it("hands on no file of the workspace from a state without the key, whatever another state asks", async () => {
    const root = workspaceWith({
      runtime: RUNTIME,
      states: {
        work: {
          triggers: { manual: { returns: [{ name: "report", type: "file" }] } },
          transitions: edge("tune"),
        },
        tune: { authoring: "read" },
      },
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
        advanceTo("tune"),
        { tool: "archmax_set_variables", args: { variables: { report: "agent/workflows/w/workflow.yaml" } } },
        { reply: "done" },
      ],
    });
    const { messages } = await turn(agent, freshSessionId(), "hand the spec on");
    // `work` carries no key, so the `file` value is refused there though `tune` reads the
    // mount; in `tune` the same value is accepted.
    const [inWork, inTune] = toolResults(messages).filter((r) => r.name === "archmax_set_variables");
    expect(inWork?.content).toContain("which this session may not read");
    expect(inWork?.content).toContain("which state 'work' does not have");
    expect(inTune?.content).toBe("Set report.");
  });

  it("validates against the host's table: clean with the mount, a warning without it", async () => {
    const { root, mounts } = workspace();
    const served = await validateWorkflow({ rootDir: root, workflow: "w", mounts });
    expect(served.diagnostics.filter((d) => (d.field ?? "").endsWith(".authoring"))).toEqual([]);

    const bare = await validateWorkflow({ rootDir: root, workflow: "w" });
    const fields = bare.diagnostics
      .filter((d) => d.message.includes("declares no authoring mount"))
      .map((d) => [d.severity, d.field]);
    expect(fields).toEqual([
      ["warning", "states.inspect.authoring"],
      ["warning", "states.improve.authoring"],
    ]);
  });
});
