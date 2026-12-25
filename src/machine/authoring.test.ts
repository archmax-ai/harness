import { describe, expect, it } from "vitest";
import type { BackendProtocolV2 } from "deepagents";
import { Workspace } from "../core/workspace.js";
import type { MountPrefixes } from "../core/zones.js";
import { WorkflowMachine } from "./machine.js";
import { parseMachineSpec } from "./spec-schema.js";

const SPEC_PATHS = { workflowYaml: "workflow.yaml", workflow: "WORKFLOW.md" };

/**
 * One table with both kinds of governed mount: `reference`, which a `mounts`
 * list opens, and `agent`, the authoring mount only the workflow's `authoring`
 * key does. The host serves both writable, so every refusal below is the spec's.
 */
const PREFIXES: MountPrefixes = {
  dirs: ["reference", "agent"],
  files: [],
  writable: ["reference", "agent"],
  governed: ["reference", "agent"],
  authoring: ["agent"],
  unsearchable: [],
};

async function machineFor(yaml: string) {
  const backend = {
    async readRaw(filePath: string) {
      if (filePath.replace(/^\/+/, "") !== "workflow.yaml") return { error: "missing" };
      return {
        data: { content: `${yaml.trim()}\n`, mimeType: "text/plain", created_at: "", modified_at: "" },
      };
    },
  } as unknown as BackendProtocolV2;
  const machine = await WorkflowMachine.load(new Workspace(backend), SPEC_PATHS);
  if (!machine) throw new Error("machine failed to load");
  return machine;
}

/** Every issue message a document draws, joined; empty when it parses. */
function issuesOf(document: unknown): string {
  const parsed = parseMachineSpec(document);
  return parsed.ok ? "" : parsed.issues.map((issue) => `${issue.path}: ${issue.message}`).join("\n");
}

/** A loop of two working states and one that is denied the authoring mount. */
const loop = (authoring: "read" | "read_write") => `
authoring: ${authoring}
states:
  inspect:
    triggers: { manual: }
    transitions:
      - to: improve
        description: Something to change.
  improve:
    transitions:
      - to: report
        description: The change is written.
  report:
    mounts:
      forbid: [agent]
`;

describe("the authoring key", () => {
  it("accepts read and read_write at the spec root, and nothing else", () => {
    const spec = (authoring: string) => ({ authoring, states: { a: { triggers: { manual: null } } } });
    expect(parseMachineSpec(spec("read")).ok).toBe(true);
    expect(parseMachineSpec(spec("read_write")).ok).toBe(true);
    expect(issuesOf(spec("write"))).toContain(
      "unknown authoring access 'write' (expected 'read' or 'read_write')",
    );
  });

  it("is the workflow's key only: a state has none", () => {
    const onState = { states: { a: { triggers: { manual: null }, authoring: "read" } } };
    expect(issuesOf(onState)).toContain("authoring");
  });

  it("answers for the workflow, and nothing for one without the key", async () => {
    expect((await machineFor(loop("read"))).authoringAccess()).toBe("read");
    expect((await machineFor(loop("read_write"))).authoringAccess()).toBe("read_write");
    const without = await machineFor("states:\n  a:\n    triggers: { manual: }");
    expect(without.authoringAccess()).toBeUndefined();
  });

  it("reads a malformed value as no access, since validate builds a machine from one", () => {
    const machine = WorkflowMachine.fromSpec({
      authoring: "write" as "read",
      states: { a: { triggers: { manual: null } } },
    });
    expect(machine.authoringAccess()).toBeUndefined();
    expect(machine.enabledMounts("a", PREFIXES)).toEqual([]);
  });
});

describe("authoring mounts", () => {
  it("opens the authoring mount in every state of the workflow", async () => {
    const machine = await machineFor(loop("read"));
    expect(machine.enabledMounts("inspect", PREFIXES)).toEqual(["agent"]);
    expect(machine.enabledMounts("improve", PREFIXES)).toEqual(["agent"]);
  });

  it("writes there only where the workflow says read_write", async () => {
    const reads = await machineFor(loop("read"));
    const writes = await machineFor(loop("read_write"));
    expect(reads.mountWritable("improve", "agent", PREFIXES)).toBe(false);
    expect(writes.mountWritable("improve", "agent", PREFIXES)).toBe(true);
  });

  it("cannot write an authoring mount the host serves read-only", async () => {
    const machine = await machineFor(loop("read_write"));
    const readOnly = { ...PREFIXES, writable: ["reference"] };
    expect(machine.enabledMounts("improve", readOnly)).toEqual(["agent"]);
    expect(machine.mountWritable("improve", "agent", readOnly)).toBe(false);
    expect(machine.workflowMountWritable("agent", readOnly)).toBe(false);
  });

  it("is opened by no mounts list, at either level", async () => {
    const machine = await machineFor(`
mounts:
  allow_always: [agent, reference]
states:
  lookup:
    triggers: { manual: }
    mounts:
      allow: [{ mount: agent, access: read_write }]
`);
    expect(machine.workflowAlwaysMounts(PREFIXES)).toEqual(["reference"]);
    expect(machine.enabledMounts("lookup", PREFIXES)).toEqual(["reference"]);
    expect(machine.mountWritable("lookup", "agent", PREFIXES)).toBe(false);
    expect(machine.workflowGrantedMounts(PREFIXES)).toEqual(["reference"]);
  });

  it("lists a state's granted mounts first, then the authoring mount", async () => {
    const machine = await machineFor(`
authoring: read_write
states:
  improve:
    triggers: { manual: }
    mounts:
      allow: [reference]
`);
    expect(machine.enabledMounts("improve", PREFIXES)).toEqual(["reference", "agent"]);
  });

  it("loses to a denial like any other mount, in the state that denies it", async () => {
    const machine = await machineFor(loop("read_write"));
    expect(machine.enabledMounts("report", PREFIXES)).toEqual([]);
    expect(machine.mountDenial("report", "agent")).toBe("state");
    expect(machine.mountReachable("report", "agent", PREFIXES)).toBe(false);
    expect(machine.mountReachable("improve", "agent", PREFIXES)).toBe(true);
  });

  it("opens nothing on a table that declares no authoring mount", async () => {
    const machine = await machineFor(loop("read_write"));
    // A bare list is the governed names of a table with no authoring mount.
    expect(machine.enabledMounts("improve", ["reference", "agent"])).toEqual([]);
    const { authoring: _none, ...plain } = PREFIXES;
    expect(machine.enabledMounts("improve", plain)).toEqual([]);
    // `agent` is then an ordinary governed mount, written only where a grant asks.
    expect(machine.mountWritable("improve", "agent", plain)).toBe(false);
  });
});

describe("authoring mounts on runtime authority", () => {
  it("are decided on the workflow's key, whatever one state denies", async () => {
    const reads = await machineFor(loop("read"));
    expect(reads.workflowGrantedMounts(PREFIXES)).toEqual(["agent"]);
    expect(reads.workflowMountWritable("agent", PREFIXES)).toBe(false);
    const writes = await machineFor(loop("read_write"));
    expect(writes.workflowMountWritable("agent", PREFIXES)).toBe(true);
  });

  it("follow the granted mounts, and lose to a workflow-wide denial", async () => {
    const spec = (forbid: string) => `
authoring: read
mounts:
  allow_always: [reference]
  forbid_always: [${forbid}]
states:
  inspect:
    triggers: { manual: }
`;
    expect((await machineFor(spec(""))).workflowGrantedMounts(PREFIXES)).toEqual(["reference", "agent"]);
    expect((await machineFor(spec("agent"))).workflowGrantedMounts(PREFIXES)).toEqual(["reference"]);
  });
});
