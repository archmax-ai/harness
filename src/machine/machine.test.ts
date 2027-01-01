import { describe, expect, it } from "vitest";
import type { BackendProtocolV2 } from "deepagents";
import { Workspace } from "../core/workspace.js";
import { DEFAULT_TOOLS, STATE_TYPE_TOOLS, WorkflowMachine } from "./machine.js";
import {
  ADD_MESSAGE_TOOL,
  ADVANCE_TOOL,
  GET_HISTORY_TOOL,
  GET_VARIABLES_TOOL,
  RAISE_TOOL,
  SET_VARIABLES_TOOL,
} from "./tool-names.js";
import { MANUAL_TRIGGER, stateTriggerIds } from "./triggers.js";
import type { MachineSpec } from "./types.js";

const SPEC_PATHS = { workflowYaml: "workflow.yaml", workflow: "WORKFLOW.md" };

/** A machine spec served as `workflow.yaml` content (pure YAML mapping). */
function fm(yaml: string): string {
  return `${yaml.trim()}\n`;
}

const MACHINE_YAML = `
states:
  identify_case:
    triggers: { manual: }
    tools:
      allow:
        - { tool: archmax_advance, args: { to: ["orders_question"] } }
    transitions:
      - to: orders_question
        description: User is asking about orders or shipping.
  orders_question:
    transitions:
      - to: done
        description: User has been answered.
  general_question:
    tools:
      allow:
        - { tool: write_file, args: { file_path: ["output/answer.json"] } }
    transitions:
      - to: done
        description: The question has been answered.
  open_state:
    transitions: []
  done:
`;

function workspaceWith(files: Record<string, string>): Workspace {
  const norm = (p: string) => `/${p.replace(/^\/+/, "")}`;
  const backend = {
    async readRaw(filePath: string) {
      const content = files[norm(filePath)];
      return content === undefined
        ? { error: "missing" }
        : { data: { content, mimeType: "text/plain", created_at: "", modified_at: "" } };
    },
  } as unknown as BackendProtocolV2;
  return new Workspace(backend);
}

async function loadMachine(extra: Record<string, string> = {}) {
  const ws = workspaceWith({ "/workflow.yaml": fm(MACHINE_YAML), ...extra });
  const machine = await WorkflowMachine.load(ws, SPEC_PATHS);
  if (!machine) throw new Error("machine failed to load");
  return machine;
}

describe("WorkflowMachine.load", () => {
  it("returns null when the spec is absent", async () => {
    expect(await WorkflowMachine.load(workspaceWith({}), SPEC_PATHS)).toBeNull();
  });

  it("returns null when the file has no frontmatter", async () => {
    const ws = workspaceWith({ "/WORKFLOW.md": "# Just a heading\n\nNo frontmatter here.\n" });
    expect(await WorkflowMachine.load(ws, SPEC_PATHS)).toBeNull();
  });

  it("preserves declared runtime metadata", async () => {
    const yaml = `
runtime:
  engine: archmax-harness
  version: "3"
states:
  s:
    triggers: { manual: }
`;
    const ws = workspaceWith({ "/workflow.yaml": fm(yaml) });
    const m = (await WorkflowMachine.load(ws, SPEC_PATHS))!;
    expect(m.spec.runtime).toEqual({ engine: "archmax-harness", version: "3" });
  });

  // The machine is a view over the document: whether a declared contract is
  // supported is the contract module's question, asked by assembly and validate.
  it("preserves an unsupported contract verbatim for the support check to refuse", async () => {
    const yaml = `
runtime:
  engine: archmax-harness
  version: "2"
states:
  s:
    triggers: { manual: }
`;
    const ws = workspaceWith({ "/workflow.yaml": fm(yaml) });
    const m = (await WorkflowMachine.load(ws, SPEC_PATHS))!;
    expect(m.spec.runtime).toEqual({ engine: "archmax-harness", version: "2" });
  });

  it("loads successfully when runtime metadata is absent", async () => {
    const m = await loadMachine();
    expect(m.spec.runtime).toBeUndefined();
  });
});

describe("WorkflowMachine graph queries", () => {
  it("derives settings and states", async () => {
    const m = await loadMachine();
    expect(m.entry).toBe("identify_case");
    expect(m.harnessSettings.timeoutMs).toBe(15_000);
    expect(Object.keys(m.spec.states)).toEqual([
      "identify_case",
      "orders_question",
      "general_question",
      "open_state",
      "done",
    ]);
    expect(m.isTerminal("done")).toBe(true);
    expect(m.isTerminal("open_state")).toBe(true);
    expect(m.isTerminal("orders_question")).toBe(false);
  });

  it("derives start states from triggers", async () => {
    // The MACHINE_YAML fixture declares `manual` on `identify_case` and no other
    // trigger, so that state is the one start state.
    const m = await loadMachine();
    expect(m.startStateForTrigger(MANUAL_TRIGGER)).toBe("identify_case");
    expect(m.startStateForTrigger("manual")).toBe("identify_case");
    expect(m.startStateForTrigger("nope")).toBeUndefined();
    expect(m.startStates()).toEqual([{ trigger: "manual", state: "identify_case" }]);
  });

  it("reads declared triggers (manual + tool) over a legacy entry", () => {
    const spec = {
      entry: "ignored",
      states: {
        identify: { triggers: { manual: null }, transitions: [{ to: "answer", description: "Test edge to answer." }] },
        on_email: { triggers: { email_received: null }, transitions: [{ to: "answer", description: "Test edge to answer." }] },
        answer: {},
        ignored: {},
      },
    };
    const m = WorkflowMachine.fromSpec(spec);
    expect(m.startStateForTrigger(MANUAL_TRIGGER)).toBe("identify");
    expect(m.startStateForTrigger("email_received")).toBe("on_email");
    expect(m.startStates()).toEqual([
      { trigger: "manual", state: "identify" },
      { trigger: "email_received", state: "on_email" },
    ]);
  });

  /**
   * One entry for every ingress: the CLI, a host firing, and a delegation all
   * ask `startStateForTrigger(MANUAL_TRIGGER)`, and there is no second accessor
   * answering it differently for one of them.
   */
  it("answers both ingresses from one lookup", () => {
    const m = WorkflowMachine.fromSpec({
      states: { enrich: { triggers: { manual: { requires: ["order_id"], returns: ["summary"] } } } },
    } as unknown as MachineSpec);

    expect(m.startStateForTrigger(MANUAL_TRIGGER)).toBe("enrich");
    expect(m.entry).toBe(m.startStateForTrigger(MANUAL_TRIGGER));
    // And the signature both ingresses are held to is the one declaration.
    expect(m.requiresForTrigger(MANUAL_TRIGGER)).toEqual(["order_id"]);
    expect(m.returnsForTrigger(MANUAL_TRIGGER)).toEqual(["summary"]);
  });

  it("reports no entry for a machine only a host trigger can start", () => {
    const m = WorkflowMachine.fromSpec({
      states: { enrich: { triggers: { enrichment_requested: null } } },
    } as unknown as MachineSpec);

    expect(m.startStateForTrigger(MANUAL_TRIGGER)).toBeUndefined();
    expect(m.startStateForTrigger("enrichment_requested")).toBe("enrich");
  });

  // A host's own decoration rides inside the declaration; the key is still the id.
  it("keeps a host-decorated declaration keyed by its trigger id", () => {
    const spec = {
      states: {
        start: {
          triggers: {
            "outlook-mail": { type: "activepieces", piece: "microsoft-outlook", event: "newEmail" },
          },
          transitions: [{ to: "answer", description: "Test edge to answer." }],
        },
        identify: { triggers: { manual: null }, transitions: [{ to: "answer", description: "Test edge to answer." }] },
        answer: {},
      },
    };
    const m = WorkflowMachine.fromSpec(spec);
    expect(m.startStateForTrigger("outlook-mail")).toBe("start");
    expect(m.startStateForTrigger(MANUAL_TRIGGER)).toBe("identify");
    expect(m.startStates()).toEqual([
      { trigger: "outlook-mail", state: "start" },
      { trigger: "manual", state: "identify" },
    ]);
  });

  it("treats every id in a state's trigger list as a start trigger for it", () => {
    const spec: MachineSpec = {
      states: {
        intake: { triggers: { manual: null, "email-received": null }, transitions: [{ to: "answer", description: "Test edge to answer." }] },
        answer: {},
      },
    };
    const m = WorkflowMachine.fromSpec(spec);
    expect(m.startStateForTrigger(MANUAL_TRIGGER)).toBe("intake");
    expect(m.startStateForTrigger("email-received")).toBe("intake");
    expect(m.startStates()).toEqual([
      { trigger: "manual", state: "intake" },
      { trigger: "email-received", state: "intake" },
    ]);
  });

  it("reports the trigger ids a state declares, in declaration order", () => {
    const spec: MachineSpec = {
      states: {
        nightly: {
          triggers: { manual: null, scheduled: { schedule: "0 9 * * *" } as never },
          transitions: [{ to: "answer", description: "Test edge to answer." }],
        },
        answer: {},
      },
    };
    expect(stateTriggerIds(spec.states.nightly!)).toEqual(["manual", "scheduled"]);
    expect(stateTriggerIds(spec.states.answer!)).toEqual([]);
  });

  it("permits only the default tools in a no-tools state of a workflow without allow_always (closed default)", async () => {
    const m = await loadMachine();
    expect(m.checkAllowed("open_state", "ls", {})).toBe(true);
    expect(m.checkAllowed("open_state", "grep", { pattern: "x" })).toBe(true);
    // The interpreter is part of that surface: evaluated code reaches only what
    // the state already permits, so running it is not itself a privilege.
    expect(m.checkAllowed("open_state", "archmax_eval", { code: "1 + 1" })).toBe(true);
    // Running an authored *file* is part of the same surface: an undeclared
    // state may execute any script, and a state entry narrows that grant.
    expect(m.checkAllowed("open_state", "archmax_run", { file_path: "scripts/x.js" })).toBe(true);
    expect(m.checkAllowed("open_state", "web_fetch", { url: "https://x" })).toBe(false);
  });

  it("allows the default tools, blocks undeclared tools in allow states", async () => {
    const m = await loadMachine();
    expect(m.checkAllowed("identify_case", "ls", {})).toBe(true);
    expect(m.checkAllowed("identify_case", "archmax_eval", { code: "1 + 1" })).toBe(true);
    expect(m.checkAllowed("identify_case", "archmax_run", { file_path: "scripts/x.js" })).toBe(true);
    expect(m.checkAllowed("identify_case", "web_fetch", { url: "https://x" })).toBe(false);
  });

  it("grants both sandbox entry points as default tools in every state", () => {
    const states = {
      // An allow block that says nothing about the interpreter.
      s: { tools: { allow: ["web_fetch"] }, transitions: [{ to: "done", description: "Test edge to done." }] },
      done: {},
    };
    const m = WorkflowMachine.fromSpec({ states });
    for (const state of ["s", "done"]) {
      expect(m.checkAllowed(state, "archmax_eval", { code: "1 + 1" })).toBe(true);
      expect(m.disclosedTools(state).has("archmax_eval")).toBe(true);
      expect(m.describeAllowed(state)).toContain("archmax_eval");
      // The file-based entry point rides on the same grant.
      expect(m.checkAllowed(state, "archmax_run", { file_path: "scripts/x.js" })).toBe(true);
      expect(m.disclosedTools(state).has("archmax_run")).toBe(true);
    }
  });

  it("lets a state narrow the default archmax_run grant to scoped files", () => {
    const m = WorkflowMachine.fromSpec({
      states: {
        s: {
          tools: { allow: [{ tool: "archmax_run", paths: ["scripts/**"] }] },
          transitions: [{ to: "done", description: "Test edge to done." }],
        },
        done: {},
      },
    });
    expect(m.checkAllowed("s", "archmax_run", { file_path: "scripts/x.js" })).toBe(true);
    expect(m.checkAllowed("s", "archmax_run", { file_path: "scratchpad/x.js" })).toBe(false);
    // `done` narrows nothing, so the unconstrained default grant stands there.
    expect(m.checkAllowed("done", "archmax_run", { file_path: "scratchpad/x.js" })).toBe(true);
  });

  it("lets tools.forbid_always close the interpreter workflow-wide", () => {
    const m = WorkflowMachine.fromSpec({
      tools: { forbid_always: [{ tool: "archmax_eval" }] },
      states: { s: { triggers: { manual: null } as const } },
    });
    // The default grant is a per-state default; a denial outranks it (the
    // kernel evaluates both denial stages ahead of the state's tools rule).
    expect(m.disclosedTools("s").has("archmax_eval")).toBe(false);
  });

  it("leaves only archmax_advance disclosed under a bare '*', and nothing in a terminal state", () => {
    const m = WorkflowMachine.fromSpec({
      tools: { forbid_always: ["*"] },
      states: {
        s: { triggers: { manual: null } as const, transitions: [{ to: "done", description: "d" }] },
        done: {},
      },
    });
    expect([...m.disclosedTools("s")]).toEqual(["archmax_advance"]);
    expect([...m.disclosedTools("done")]).toEqual([]);
  });

  it("grants write_todos as a default tool in every state and profile", () => {
    const states = {
      s: { tools: { allow: ["read_file"] }, transitions: [{ to: "done", description: "Test edge to done." }] },
      done: {},
    };
    // A default tool, like the filesystem surface: granted in every state of a
    // workflow without allow_always, a terminal state included.
    for (const m of [WorkflowMachine.fromSpec({ states })]) {
      for (const state of ["s", "done"]) {
        expect(m.checkAllowed(state, "write_todos", {})).toBe(true);
        expect(m.disclosedTools(state).has("write_todos")).toBe(true);
        expect(m.describeAllowed(state)).toContain("write_todos");
      }
    }
  });

  it("never treats task as a default tool, whatever the workflow declares", () => {
    // `task` is Deep Agents' subagent dispatch, which exists in the assembled
    // list whatever the workflow declares. Grading is a grader state, so nothing
    // puts the tool in front of a model: not the agent, not a grader.
    const machine = WorkflowMachine.fromSpec({
      states: {
        start: { triggers: { manual: null }, transitions: [{ to: "review", description: "Drafted." }] },
        review: {
          type: "grader",
          instructions: "Judge the tone.",
          transitions: [{ to: "start", description: "Send it back." }],
        },
      },
    });
    expect(machine.disclosedTools("start").has("task")).toBe(false);
    expect(machine.disclosedTools("review").has("task")).toBe(false);
  });

  it("discloses a conditional built-in in exactly the state that grants it", () => {
    const m = WorkflowMachine.fromSpec({
      states: {
        s: { tools: { allow: ["task"] }, transitions: [{ to: "done", description: "Test edge to done." }] },
        done: {},
      },
    });
    expect(m.disclosedTools("s").has("task")).toBe(true);
    expect(m.disclosedTools("done").has("task")).toBe(false);
  });

  it("always allows archmax_advance regardless of target (edge check gates the target)", async () => {
    const m = await loadMachine();
    // Static governance no longer scopes archmax_advance; any target is permitted
    // here and the transition edge check rejects undeclared targets separately.
    expect(m.checkAllowed("identify_case", "archmax_advance", { to: "orders_question" })).toBe(true);
    expect(m.checkAllowed("identify_case", "archmax_advance", { to: "done" })).toBe(true);
    expect(m.checkAllowed("general_question", "archmax_advance", { to: "done" })).toBe(true);
  });

  it("treats host-declared essentialTools as always-on (disclosed and permitted everywhere)", () => {
    const spec = {
      states: {
        // A terminal state with no tools block: only the default and host tools are open.
        answer: { triggers: { manual: null } as const },
      },
    };
    const m = WorkflowMachine.fromSpec(spec, ["get_markdown", "archive_file"]);

    // Permitted in a state that declares nothing, exactly like a built-in.
    expect(m.checkAllowed("answer", "get_markdown", { path: "a.pdf" })).toBe(true);
    expect(m.checkAllowed("answer", "archive_file", { source: "a", destination: "b" })).toBe(true);
    // An undeclared tool is still closed by default.
    expect(m.checkAllowed("answer", "download", { url: "https://x" })).toBe(false);

    // Disclosed to the model alongside the built-in surface.
    const disclosed = m.disclosedTools("answer");
    expect(disclosed.has("get_markdown")).toBe(true);
    expect(disclosed.has("archive_file")).toBe(true);
    expect(disclosed.has("download")).toBe(false);
    expect(disclosed.has("read_file")).toBe(true);

    // Surfaced in the human/agent-facing allow description.
    expect(m.describeAllowed("answer")).toContain("get_markdown");
  });

  it("keeps the default set unchanged when no essentialTools are declared", () => {
    const spec = { states: { answer: { triggers: { manual: null } as const } } };
    const m = WorkflowMachine.fromSpec(spec);
    expect(m.checkAllowed("answer", "get_markdown", { path: "a.pdf" })).toBe(false);
    expect(m.disclosedTools("answer").has("get_markdown")).toBe(false);
    expect(m.disclosedTools("answer").has("read_file")).toBe(true);
  });

  it("allows any args when an allow entry omits args", async () => {
    const yaml = `
states:
  s:
    triggers: { manual: }
    tools:
      allow: [ls]
`;
    const ws = workspaceWith({ "/workflow.yaml": fm(yaml) });
    const m = (await WorkflowMachine.load(ws, SPEC_PATHS))!;
    expect(m.checkAllowed("s", "ls", { any: "thing" })).toBe(true);
  });

  it("resolves transitions and their descriptions", async () => {
    const m = await loadMachine();
    expect(m.getTransition("identify_case", "orders_question")).toBeDefined();
    expect(m.transitionTargets("identify_case")).toEqual(["orders_question"]);
    const route = m.getTransition("identify_case", "orders_question");
    expect(route?.description).toContain("orders");

    expect(m.getTransition("general_question", "done")).toBeDefined();
  });

  it("exposes per-state instructions when declared", async () => {
    const yaml = `
states:
  a:
    triggers: { manual: }
    instructions: "Read skills/a/SKILL.md and answer."
    transitions:
      - to: done
        description: finish
  b:
    transitions:
      - to: done
        description: finish
  done:
`;
    const ws = workspaceWith({ "/workflow.yaml": fm(yaml) });
    const m = (await WorkflowMachine.load(ws, SPEC_PATHS))!;
    expect(m.spec.states.a?.instructions).toBe("Read skills/a/SKILL.md and answer.");
    expect(m.spec.states.b?.instructions).toBeUndefined();
    expect(m.spec.states.missing?.instructions).toBeUndefined();
  });

  it("exposes a state's title when declared, keyed by slug", async () => {
    const yaml = `
states:
  a:
    triggers: { manual: }
    title: "Do the thing"
    transitions:
      - to: done
        description: finish
  done: {}
`;
    const ws = workspaceWith({ "/workflow.yaml": fm(yaml) });
    const m = (await WorkflowMachine.load(ws, SPEC_PATHS))!;
    expect(m.spec.states.a?.title).toBe("Do the thing");
    // Untitled and unknown states both have no title; the slug stays the identity.
    expect(m.spec.states.done?.title).toBeUndefined();
    expect(m.spec.states["Do the thing"]).toBeUndefined();
    expect(Object.keys(m.spec.states)).toEqual(["a", "done"]);
  });
});

describe("WorkflowMachine allow-only governance and allow_always", () => {
  const YAML = `
tools:
  allow_always:
    - read_file
    - { tool: archive_file, paths: ["output/**"] }
    - { tool: write_file, args: { file_path: ["output/**"] } }
states:
  constrained:
    triggers: { manual: }
    tools:
      allow:
        - { tool: read_file, args: { file_path: ["skills/**"] } }
        - { tool: archmax_run, paths: ["scripts/**"] }
    transitions:
      - to: done
        description: go
  done:
`;

  async function load() {
    const ws = workspaceWith({ "/workflow.yaml": fm(YAML) });
    const m = await WorkflowMachine.load(ws, SPEC_PATHS);
    if (!m) throw new Error("machine failed to load");
    return m;
  }

  it("permits allow_always non-essential tools not mentioned by an allow state", async () => {
    const m = await load();
    // archive_file is not essential and not in `constrained`'s allow list, but
    // allow_always grants it for output/**.
    expect(m.checkAllowed("constrained", "archive_file", { file_path: "output/x.json" })).toBe(true);
    expect(m.checkAllowed("constrained", "archive_file", { file_path: "other/x.json" })).toBe(false);
  });

  it("grants a default tool the declared list omits only where a state names it", async () => {
    const m = await load();
    // allow_always is declared and omits archmax_run, so `constrained`'s entry is
    // what grants it there (narrowed to scripts/**), and `done` has none.
    expect(m.checkAllowed("constrained", "archmax_run", { file_path: "scripts/x.js" })).toBe(true);
    expect(m.checkAllowed("constrained", "archmax_run", { file_path: "other/x.js" })).toBe(false);
    expect(m.checkAllowed("done", "archmax_run", { file_path: "other/x.js" })).toBe(false);
    // The interpreter is named nowhere, so it is granted nowhere.
    expect(m.checkAllowed("constrained", "archmax_eval", { code: "1 + 1" })).toBe(false);
    expect(m.checkAllowed("done", "archmax_eval", { code: "1 + 1" })).toBe(false);
  });

  it("enforces an allow_always constraint on a default tool", async () => {
    const m = await load();
    // write_file is granted by the declared list only, on output/**.
    expect(m.checkAllowed("constrained", "write_file", { file_path: "output/x.json" })).toBe(true);
    expect(m.checkAllowed("constrained", "write_file", { file_path: "notes/x.json" })).toBe(false);
    expect(m.checkAllowed("done", "write_file", { file_path: "notes/x.json" })).toBe(false);
  });

  it("lets a per-state allow constraint override the workflow-wide grant", async () => {
    const m = await load();
    // read_file is in allow_always, but the state constrains it to skills/** —
    // the narrower state entry wins.
    expect(m.checkAllowed("constrained", "read_file", { file_path: "skills/a.md" })).toBe(true);
    expect(m.checkAllowed("constrained", "read_file", { file_path: "data/orders.json" })).toBe(false);
  });

  it("permits only the declared grant in a no-tools state", async () => {
    const m = await load();
    expect(m.checkAllowed("done", "read_file", { file_path: "anywhere/x.json" })).toBe(true);
    expect(m.checkAllowed("done", "write_file", { file_path: "output/x.json" })).toBe(true);
    // A declared list replaces the default tools rather than adding to them.
    expect(m.checkAllowed("done", "ls", {})).toBe(false);
    expect(m.checkAllowed("done", "write_todos", {})).toBe(false);
    expect(m.checkAllowed("done", "web_fetch", { url: "https://x" })).toBe(false);
  });

  it("describes a no-tools state as the declared grant it enforces", async () => {
    const m = await load();
    const parts = m.describeAllowed("done").split(", ");
    expect(parts).toContain("read_file");
    expect(parts).toContain("archive_file(file_path=output/**)");
    expect(parts).toContain("write_file(file_path=output/**)");
    // None of the default tools the declared list omits is presented.
    for (const tool of ["ls", "write_todos", "archmax_eval", "archmax_run"]) {
      expect(parts.some((part) => part === tool || part.startsWith(`${tool}(`))).toBe(false);
    }
    // `done` is terminal, so archmax_advance can never succeed there.
    expect(parts).not.toContain("archmax_advance");
  });

  it("describes an allow state from the same entries it enforces", async () => {
    const m = await load();
    const parts = m.describeAllowed("constrained").split(", ");
    expect(parts).toContain("read_file(file_path=skills/**)");
    expect(parts).toContain("archmax_run(file_path=scripts/**)");
    expect(parts).toContain("archmax_advance");
    // The workflow-wide write_file constraint binds here, so it is presented.
    expect(parts).toContain("write_file(file_path=output/**)");
    expect(parts).not.toContain("write_todos");
  });

  it("describes the argument constraints that bind in an allow state", async () => {
    const m = await load();
    const lines = m.describeArgConstraints("constrained");
    // The state's own arg-constrained entry.
    expect(lines).toContain("- read_file: file_path must match 'skills/**'");
    // allow_always arg-constrained grants the state does not mention bind.
    expect(lines).toContain("- archive_file: file_path must match 'output/**'");
    expect(lines).toContain("- write_file: file_path must match 'output/**'");
    // The state's own entry granting the file-based sandbox tool binds too.
    expect(lines).toContain("- archmax_run: file_path must match 'scripts/**'");
  });

  it("describes only binding allow_always constraints in a no-tools state", async () => {
    const m = await load();
    const lines = m.describeArgConstraints("done");
    // `constrained`'s archmax_run entry is that state's, not the workflow's.
    expect(lines).toEqual([
      "- archive_file: file_path must match 'output/**'",
      "- write_file: file_path must match 'output/**'",
    ]);
  });

  it("returns no argument constraints when none are declared", async () => {
    const yaml = `
states:
  s:
    triggers: { manual: }
    tools:
      allow: [ls, web_fetch]
`;
    const ws = workspaceWith({ "/workflow.yaml": fm(yaml) });
    const m = (await WorkflowMachine.load(ws, SPEC_PATHS))!;
    expect(m.describeArgConstraints("s")).toEqual([]);
  });

  it("lists every allowed value of a multi-glob argument constraint", async () => {
    const yaml = `
states:
  s:
    triggers: { manual: }
    tools:
      allow:
        - { tool: move_email, args: { destinationFolderId: ["AQMkFolderA=", "AQMkFolderB="] } }
`;
    const ws = workspaceWith({ "/workflow.yaml": fm(yaml) });
    const m = (await WorkflowMachine.load(ws, SPEC_PATHS))!;
    expect(m.describeArgConstraints("s")).toEqual([
      "- move_email: destinationFolderId must match one of: 'AQMkFolderA=', 'AQMkFolderB='",
    ]);
  });

  it("discloses allow_always, state entries, and archmax_advance per state", async () => {
    const m = await load();
    const constrained = m.disclosedTools("constrained");
    expect(constrained.has("read_file")).toBe(true);
    expect(constrained.has("write_file")).toBe(true);
    expect(constrained.has("archmax_run")).toBe(true);
    expect(constrained.has("archmax_advance")).toBe(true);
    expect(constrained.has("ls")).toBe(false);
    expect(constrained.has("web_fetch")).toBe(false);

    const done = m.disclosedTools("done");
    expect(done.has("archmax_advance")).toBe(false);
    expect(done.has("read_file")).toBe(true);
    // A default tool the declared list omits is not disclosed, terminal or not.
    expect(done.has("write_todos")).toBe(false);
    expect(done.has("archmax_run")).toBe(false);
  });

  it("grants the default tools when allow_always is absent, and exactly the list when declared", () => {
    const states = {
      s: { tools: { allow: ["web_fetch"] }, transitions: [{ to: "done", description: "Test edge to done." }] },
      done: {},
    };
    const absent = WorkflowMachine.fromSpec({ tools: { forbid_always: ["archmax_reset"] }, states });
    const declared = WorkflowMachine.fromSpec({ tools: { allow_always: ["read_file", "ls"] }, states });
    for (const tool of DEFAULT_TOOLS) {
      expect(absent.disclosedTools("done").has(tool)).toBe(true);
      expect(declared.disclosedTools("done").has(tool)).toBe(tool === "read_file" || tool === "ls");
    }
    expect(declared.checkAllowed("s", "write_file", { file_path: "scratchpad/x.md" })).toBe(false);
    expect(declared.checkAllowed("s", "web_fetch", { url: "https://x" })).toBe(true);
  });

  it("reads an empty allow_always as a declaration: every tool is state-specific", () => {
    const m = WorkflowMachine.fromSpec({
      tools: { allow_always: [] },
      states: {
        s: { tools: { allow: ["write_file"] }, transitions: [{ to: "done", description: "Test edge to done." }] },
        done: {},
      },
    });
    expect([...m.disclosedTools("done")].sort()).toEqual(
      ["archmax_get_variables", "archmax_raise", "archmax_reset", "archmax_set_variables", "archmax_wait"],
    );
    expect(m.checkAllowed("done", "read_file", { file_path: "a.md" })).toBe(false);
    expect(m.checkAllowed("s", "write_file", { file_path: "a.md" })).toBe(true);
  });

  it("keeps the host's essentialTools always-on under a declared allow_always", () => {
    const m = WorkflowMachine.fromSpec(
      { tools: { allow_always: ["read_file"] }, states: { answer: { triggers: { manual: null } as const } } },
      ["get_markdown"],
    );
    expect(m.checkAllowed("answer", "get_markdown", { path: "a.pdf" })).toBe(true);
    expect(m.disclosedTools("answer").has("get_markdown")).toBe(true);
    expect(m.disclosedTools("answer").has("write_file")).toBe(false);
  });

  it("opens the working areas only to a default tool the state is granted, or a host tool", () => {
    const m = WorkflowMachine.fromSpec(
      {
        tools: { allow_always: ["read_file"] },
        states: {
          draft: {
            tools: { allow: [{ tool: "write_file", paths: ["reports/**"] }, "web_fetch"] },
            transitions: [{ to: "done", description: "Test edge to done." }],
          },
          done: {},
        },
      },
      ["get_markdown"],
    );
    // Granted by a narrowing state entry: the areas stay open to it there.
    expect(m.opensWorkingAreas("draft", "write_file")).toBe(true);
    // Not granted in `done`: the areas do not make it callable.
    expect(m.opensWorkingAreas("done", "write_file")).toBe(false);
    // Granted by the declared list in every state.
    expect(m.opensWorkingAreas("done", "read_file")).toBe(true);
    // A host essential tool, always; a granted non-default tool, never.
    expect(m.opensWorkingAreas("done", "get_markdown")).toBe(true);
    expect(m.opensWorkingAreas("draft", "web_fetch")).toBe(false);
  });

  it("answers whether some state discloses a tool, denials included", () => {
    const states = {
      s: { tools: { allow: ["write_todos"] }, transitions: [{ to: "done", description: "Test edge to done." }] },
      done: {},
    };
    expect(WorkflowMachine.fromSpec({ states }).grantsAnywhere("write_todos")).toBe(true);
    expect(WorkflowMachine.fromSpec({ tools: { allow_always: [] }, states }).grantsAnywhere("write_todos")).toBe(true);
    expect(
      WorkflowMachine.fromSpec({ tools: { allow_always: [], forbid_always: ["write_todos"] }, states })
        .grantsAnywhere("write_todos"),
    ).toBe(false);
    expect(
      WorkflowMachine.fromSpec({ tools: { allow_always: [] }, states: { done: {} } }).grantsAnywhere("write_todos"),
    ).toBe(false);
  });

  it("never discloses a tool tools.forbid_always denies", () => {
    const m = WorkflowMachine.fromSpec({
      tools: { forbid_always: [{ tool: "archmax_run" }] },
      states: {
        s: { tools: { allow: ["archmax_run", "web_fetch"] }, transitions: [{ to: "done", description: "Test edge to done." }] },
        done: {},
      },
    });
    const disclosed = m.disclosedTools("s");
    expect(disclosed.has("archmax_run")).toBe(false);
    expect(disclosed.has("web_fetch")).toBe(true);
  });

  it("hides a tool the active state denies, and only there", () => {
    const m = WorkflowMachine.fromSpec({
      tools: { allow_always: [{ tool: "web_fetch" }] },
      states: {
        route: { tools: { forbid: [{ tool: "web_fetch" }] }, transitions: [{ to: "work", description: "Test edge to work." }] },
        work: { transitions: [{ to: "done", description: "Test edge to done." }] },
        done: {},
      },
    });
    expect(m.disclosedTools("route").has("web_fetch")).toBe(false);
    expect(m.disclosedTools("work").has("web_fetch")).toBe(true);
    expect(m.describeAllowed("route")).not.toContain("web_fetch");
  });

  it("keeps a guarded denial disclosed, because it denies only some calls", () => {
    const m = WorkflowMachine.fromSpec({
      tools: {
        allow_always: [{ tool: "write_file" }],
        forbid_always: [{ tool: "write_file", paths: ["logs/**"] }],
      },
      states: { s: { triggers: { manual: null } as const } },
    });
    // Name-level disclosure, argument enforcement at call time — the same rule
    // the grant side follows for a guarded allow entry.
    expect(m.disclosedTools("s").has("write_file")).toBe(true);
  });

  it("reports which level denies a skill, for the refusal's reason", () => {
    const m = WorkflowMachine.fromSpec({
      skills: { allow_always: ["orders"], forbid_always: ["secrets"] },
      states: {
        route: { skills: { forbid: ["orders"] }, transitions: [{ to: "done", description: "Test edge to done." }] },
        done: {},
      },
    });
    expect(m.skillDenial("route", "secrets")).toBe("workflow");
    expect(m.skillDenial("route", "orders")).toBe("state");
    expect(m.skillDenial("done", "orders")).toBeUndefined();
    expect(m.forbiddenSkills("route")).toEqual(["secrets", "orders"]);
  });

});

/**
 * One place decides what a state may use, for every state type: the kernel's
 * grant, prompt disclosure and an automated state's own tool list all read
 * `controlTools`, `checkAllowed` and `disclosedTools`. An automated state (a
 * grader or a code state) cannot park or reset, is never offered the planning
 * list or the sandbox entry points, and only a grader reads the history; agent
 * and human states keep the surface they always had.
 */
describe("tool surfaces by state type", () => {
  const AGENT_ONLY = ["write_todos", "archmax_eval", "archmax_run"];
  const PARK_AND_RESET = ["archmax_wait", "archmax_reset"];

  const spec: MachineSpec = {
    // A declared `allow_always` replaces the default tools, so it keeps them and adds one.
    tools: {
      allow_always: [
        ...[...DEFAULT_TOOLS].filter((tool) => tool !== "archmax_run"),
        "web_fetch",
        { tool: "archmax_run", paths: ["skills/**"] },
      ],
    },
    states: {
      draft: { triggers: { manual: null }, transitions: [{ to: "screen", description: "Drafted." }] },
      screen: {
        type: "code",
        script: "scripts/screen.js",
        // Agent-only entries an automated state is never offered (a lint error);
        // `search` is an ordinary grant and stands.
        tools: { allow: ["archmax_run", { tool: "archmax_eval" }, "write_todos", "search"] },
        transitions: [{ to: "review", description: "Screened." }],
      },
      review: {
        type: "grader",
        instructions: "Judge the tone.",
        transitions: [
          { to: "approve", description: "The tone is right." },
          { to: "draft", description: "Send it back with the correction." },
        ],
      },
      approve: {
        type: "human",
        instructions: "Approve the reply.",
        transitions: [{ to: "record", description: "Approve." }],
      },
      record: { type: "code", script: "scripts/record.js" },
    },
  };
  const machine = WorkflowMachine.fromSpec(spec);

  it("reads each state's type, agent by default", () => {
    expect(machine.stateType("draft")).toBe("agent");
    expect(machine.stateType("screen")).toBe("code");
    expect(machine.stateType("review")).toBe("grader");
    expect(machine.stateType("approve")).toBe("human");
    expect(machine.stateType("missing")).toBe("agent");

    expect(machine.isCodeState("screen")).toBe(true);
    expect(machine.isGraderState("review")).toBe(true);
    expect(machine.isHumanState("approve")).toBe(true);
    expect(["draft", "screen", "review", "approve", "record"].filter((s) => machine.isAutomatedState(s))).toEqual(
      ["screen", "review", "record"],
    );
  });

  it("gives each type its control set", () => {
    expect(machine.controlTools("draft")).toBe(STATE_TYPE_TOOLS.agent.controls);
    expect(machine.controlTools("approve")).toBe(STATE_TYPE_TOOLS.agent.controls);
    expect(machine.controlTools("screen")).toBe(STATE_TYPE_TOOLS.code.controls);
    expect(machine.controlTools("review")).toBe(STATE_TYPE_TOOLS.grader.controls);
    expect([...STATE_TYPE_TOOLS.code.controls].sort()).toEqual([
      ADD_MESSAGE_TOOL,
      ADVANCE_TOOL,
      GET_HISTORY_TOOL,
      GET_VARIABLES_TOOL,
      RAISE_TOOL,
      SET_VARIABLES_TOOL,
    ]);
    expect([...STATE_TYPE_TOOLS.grader.controls].sort()).toEqual([
      ADVANCE_TOOL,
      GET_HISTORY_TOOL,
      GET_VARIABLES_TOOL,
      RAISE_TOOL,
      SET_VARIABLES_TOOL,
    ]);
  });

  it("offers a code state its controls and file tools, and nothing an agent's loop uses", () => {
    const disclosed = machine.disclosedTools("screen");
    for (const tool of [ADVANCE_TOOL, RAISE_TOOL, GET_VARIABLES_TOOL, SET_VARIABLES_TOOL, GET_HISTORY_TOOL, ADD_MESSAGE_TOOL]) {
      expect(disclosed.has(tool)).toBe(true);
      expect(machine.checkAllowed("screen", tool, {})).toBe(true);
    }
    for (const tool of [...AGENT_ONLY, ...PARK_AND_RESET]) {
      expect(disclosed.has(tool)).toBe(false);
      // Not even through the state's own entries naming them.
      expect(machine.checkAllowed("screen", tool, { file_path: "skills/x/scripts/a.js" })).toBe(false);
    }
    // The file tools, an ordinary own grant and an ordinary always-on grant stay.
    for (const tool of ["read_file", "write_file", "ls", "search", "web_fetch"]) {
      expect(disclosed.has(tool)).toBe(true);
    }
  });

  it("withholds archmax_advance in a terminal code state, keeping the other controls", () => {
    const disclosed = machine.disclosedTools("record");
    expect(disclosed.has(ADVANCE_TOOL)).toBe(false);
    expect(disclosed.has(RAISE_TOOL)).toBe(true);
    expect(disclosed.has(GET_VARIABLES_TOOL)).toBe(true);
    expect(disclosed.has(SET_VARIABLES_TOOL)).toBe(true);
    expect(disclosed.has(ADD_MESSAGE_TOOL)).toBe(true);
    for (const tool of [...AGENT_ONLY, ...PARK_AND_RESET]) expect(disclosed.has(tool)).toBe(false);
  });

  it("offers a grader a code state's controls except the message control", () => {
    const disclosed = machine.disclosedTools("review");
    expect(machine.checkAllowed("review", GET_HISTORY_TOOL, {})).toBe(true);
    for (const tool of STATE_TYPE_TOOLS.grader.controls) expect(disclosed.has(tool)).toBe(true);
    for (const tool of [...AGENT_ONLY, ...PARK_AND_RESET, ADD_MESSAGE_TOOL]) {
      expect(disclosed.has(tool)).toBe(false);
      expect(machine.checkAllowed("review", tool, {})).toBe(false);
    }
  });

  it("leaves agent and human states unchanged, with no history tool", () => {
    for (const state of ["draft", "approve"]) {
      const disclosed = machine.disclosedTools(state);
      for (const tool of [...AGENT_ONLY, ...PARK_AND_RESET, ADVANCE_TOOL, RAISE_TOOL]) {
        expect(disclosed.has(tool)).toBe(true);
        // `archmax_run` is narrowed workflow-wide to `skills/**`.
        const args = tool === "archmax_run" ? { file_path: "skills/x.js" } : {};
        expect(machine.checkAllowed(state, tool, args)).toBe(true);
      }
      for (const tool of [GET_HISTORY_TOOL, ADD_MESSAGE_TOOL]) {
        expect(disclosed.has(tool)).toBe(false);
        expect(machine.checkAllowed(state, tool, {})).toBe(false);
      }
    }
  });

  it("describes an automated state from the same surface it enforces", () => {
    const code = machine.describeAllowed("screen");
    expect(code).toContain(ADVANCE_TOOL);
    expect(code).toContain(RAISE_TOOL);
    expect(code).toContain("search");
    expect(code).toContain(GET_HISTORY_TOOL);
    for (const tool of [...AGENT_ONLY, ...PARK_AND_RESET]) {
      expect(code).not.toContain(tool);
    }
    const grader = machine.describeAllowed("review");
    expect(grader).toContain(GET_HISTORY_TOOL);
    for (const tool of [...AGENT_ONLY, ...PARK_AND_RESET]) expect(grader).not.toContain(tool);
  });

  it("keeps the host's essential tools in an automated state", () => {
    const withHost = WorkflowMachine.fromSpec(spec, ["get_markdown"]);
    expect(withHost.disclosedTools("screen").has("get_markdown")).toBe(true);
    expect(withHost.checkAllowed("review", "get_markdown", {})).toBe(true);
  });

  it("never offers an automated state parking or resetting, whatever the workflow-wide grant names", () => {
    const granting = WorkflowMachine.fromSpec({
      ...spec,
      tools: { allow_always: [...(spec.tools?.allow_always ?? []), ...PARK_AND_RESET] },
    });
    for (const state of ["screen", "review"]) {
      for (const tool of PARK_AND_RESET) {
        expect(granting.disclosedTools(state).has(tool)).toBe(false);
        expect(granting.checkAllowed(state, tool, {})).toBe(false);
      }
    }
    for (const tool of PARK_AND_RESET) expect(granting.checkAllowed("draft", tool, {})).toBe(true);
  });

  it("lets a denial withhold a control in an automated state", () => {
    const denied = WorkflowMachine.fromSpec({
      ...spec,
      tools: { forbid_always: [SET_VARIABLES_TOOL] },
    });
    expect(denied.disclosedTools("screen").has(SET_VARIABLES_TOOL)).toBe(false);
    expect(denied.disclosedTools("review").has(SET_VARIABLES_TOOL)).toBe(false);
  });
});


describe("delegation targets", () => {
  const withAllow = (allow: string) =>
    fm(`
title: Delegating
states:
  triage:
    triggers: { manual: }
    tools:
${allow}
    transitions:
      - to: done
        description: Done.
  open_state:
    transitions: []
  done:
`);

  const load = async (yaml: string) => {
    const machine = await WorkflowMachine.load(
      workspaceWith({ "/workflow.yaml": yaml }),
      SPEC_PATHS,
    );
    if (!machine) throw new Error("machine failed to load");
    return machine;
  };

  it("reads targets off a state's allow list and off allow_always", async () => {
    const machine = await load(
      fm(`
title: Delegating
tools:
  allow_always:
    - archmax_workflow_audit
states:
  triage:
    triggers: { manual: }
    tools:
      allow:
        - read_file
        - archmax_workflow_enrich-order
    transitions: []
`),
    );
    expect(machine.delegationTargets().sort()).toEqual(["audit", "enrich-order"]);
  });

  it("resolves nothing for a workflow that names no target", async () => {
    const machine = await load(withAllow("      allow:\n        - read_file"));
    expect(machine.delegationTargets()).toEqual([]);
  });

  it("gives a state that names no target none", async () => {
    // Nothing special about delegation here: the surface is closed by default,
    // so a state that names no target may call none.
    const machine = await load(
      fm(`
title: Delegating
states:
  triage:
    triggers: { manual: }
    tools:
      allow:
        - archmax_workflow_enrich-order
    transitions:
      - to: open_state
        description: Continue.
  open_state:
    transitions: []
`),
    );
    expect(machine.delegationTargets("triage")).toEqual(["enrich-order"]);
    expect(machine.delegationTargets("open_state")).toEqual([]);
  });

  it("grants an allow_always target to every state", async () => {
    const machine = await load(
      fm(`
title: Delegating
tools:
  allow_always:
    - archmax_workflow_audit
states:
  triage:
    triggers: { manual: }
    transitions: []
`),
    );
    expect(machine.delegationTargets("triage")).toEqual(["audit"]);
  });

  it("discloses and permits a delegation tool the state names", async () => {
    const machine = await load(
      withAllow("      allow:\n        - archmax_workflow_enrich-order"),
    );
    // No rule of its own: it is disclosed and enforced by exactly the mechanism
    // every other named non-essential tool is.
    expect(machine.disclosedTools("triage").has("archmax_workflow_enrich-order")).toBe(true);
    expect(machine.checkAllowed("triage", "archmax_workflow_enrich-order", {})).toBe(true);
  });

  it("blocks a delegation tool a state does not name", async () => {
    const machine = await load(withAllow("      allow:\n        - read_file"));
    expect(machine.disclosedTools("triage").has("archmax_workflow_enrich-order")).toBe(false);
    expect(machine.checkAllowed("triage", "archmax_workflow_enrich-order", {})).toBe(false);
    // Not rescued by the always-allowed or essential sets, which is what keeps
    // the closed-by-default rule sufficient here.
    expect(machine.checkAllowed("open_state", "archmax_workflow_enrich-order", {})).toBe(false);
  });

  it("keeps a denied delegation tool undisclosed", async () => {
    const machine = await load(
      fm(`
title: Delegating
tools:
  forbid_always:
    - archmax_workflow_enrich-order
states:
  triage:
    triggers: { manual: }
    tools:
      allow:
        - archmax_workflow_enrich-order
    transitions: []
`),
    );
    expect(machine.disclosedTools("triage").has("archmax_workflow_enrich-order")).toBe(false);
  });

  it("moves the spec hash when the target set changes", async () => {
    const before = await load(withAllow("      allow:\n        - read_file"));
    const after = await load(
      withAllow("      allow:\n        - read_file\n        - archmax_workflow_enrich-order"),
    );
    expect(after.specHash).not.toBe(before.specHash);
  });
});

describe("WorkflowMachine.disabled", () => {
  const states = { a: { triggers: { [MANUAL_TRIGGER]: null }, transitions: [] } };

  it("reports a spec with no `disabled` key as enabled", () => {
    expect(WorkflowMachine.fromSpec({ states }).disabled).toBe(false);
  });

  it("reads `disabled: false` as enabled", () => {
    expect(WorkflowMachine.fromSpec({ states, disabled: false }).disabled).toBe(false);
  });

  it("reads `disabled: true` as disabled", () => {
    expect(WorkflowMachine.fromSpec({ states, disabled: true }).disabled).toBe(true);
  });

  it("reads an explicit null as enabled — the key is declared and cleared", () => {
    const spec = { states, disabled: null } as unknown as MachineSpec;
    expect(WorkflowMachine.fromSpec(spec).disabled).toBe(false);
  });

  // Fail-closed: a switch whose purpose is to stop turns reads an
  // uninterpretable value as *stopped*. `validate` reports the value itself.
  it.each([
    ["a string", "no"],
    ["the string 'false'", "false"],
    ["a number", 0],
    ["a mapping", { reason: "retired" }],
    ["a list", ["retired"]],
  ])("reads %s as disabled", (_label, value) => {
    const spec = { states, disabled: value } as unknown as MachineSpec;
    expect(WorkflowMachine.fromSpec(spec).disabled).toBe(true);
  });

  it("is still a usable machine — the flag is not a load failure", async () => {
    const warnings: string[] = [];
    const machine = await WorkflowMachine.load(
      workspaceWith({ "/workflow.yaml": fm(`disabled: true\n${MACHINE_YAML}`) }),
      SPEC_PATHS,
      (event) => {
        if (event.type === "warning") warnings.push(event.message);
      },
    );
    expect(machine).not.toBeNull();
    // Reported, not refused: the flag is a lint warning on the load.
    expect(warnings.some((w) => w.includes("is disabled"))).toBe(true);
    expect(machine?.disabled).toBe(true);
    expect(machine?.startStateForTrigger(MANUAL_TRIGGER)).toBe("identify_case");
  });

  it("moves the spec hash, so a run records which definition it ran under", () => {
    expect(WorkflowMachine.fromSpec({ states, disabled: true }).specHash).not.toBe(
      WorkflowMachine.fromSpec({ states }).specHash,
    );
  });
});

describe("the model a state runs on", () => {
  const spec: MachineSpec = {
    settings: { model: "small-model" },
    states: {
      triage: { triggers: { [MANUAL_TRIGGER]: null }, transitions: [{ to: "draft", description: "Test edge to draft." }] },
      draft: { model: "large-model", transitions: [{ to: "done", description: "Test edge to done." }] },
      done: {},
    },
  };

  it("reads the state's model, then the workflow's", () => {
    const machine = WorkflowMachine.fromSpec(spec);
    expect(machine.modelFor("draft")).toEqual({ id: "large-model" });
    expect(machine.modelFor("triage")).toEqual({ id: "small-model" });
  });

  it("takes the more specific declaration whole, never one's id with the other's connection", () => {
    const connected = { id: "small-model", connection: "reviews", reasoningEffort: "high" };
    const machine = WorkflowMachine.fromSpec({ ...spec, settings: { model: connected } });
    expect(machine.modelFor("triage")).toEqual(connected);
    expect(machine.modelFor("draft")).toEqual({ id: "large-model" });
  });

  it("leaves the choice to the assembly when neither position names one", () => {
    const machine = WorkflowMachine.fromSpec({ states: spec.states });
    expect(machine.modelFor("draft")).toEqual({ id: "large-model" });
    expect(machine.modelFor("triage")).toBeUndefined();
  });

  it("lists every position that declares a model, the workflow's first", () => {
    expect(WorkflowMachine.fromSpec(spec).declaredModels()).toEqual([
      { at: "settings.model", model: { id: "small-model" } },
      { at: "states.draft.model", model: { id: "large-model" } },
    ]);
    expect(WorkflowMachine.fromSpec({ states: { a: {} } }).declaredModels()).toEqual([]);
  });

  it("moves the spec hash, because a declared model changes what runs", () => {
    expect(WorkflowMachine.fromSpec(spec).specHash).not.toBe(
      WorkflowMachine.fromSpec({ states: spec.states }).specHash,
    );
  });
});

describe("ownerOf", () => {
  it("names the state whose locks list a variable, and no state for any other", () => {
    const machine = WorkflowMachine.fromSpec({
      states: {
        lookup: { triggers: { manual: null }, locks: ["order_id"], transitions: [{ to: "act", description: "Found." }] },
        act: {},
      },
    });
    expect(machine.ownerOf("order_id")).toBe("lookup");
    expect(machine.ownerOf("note")).toBeUndefined();
  });
});
