import { describe, expect, it } from "vitest";
import type { BackendProtocolV2 } from "deepagents";
import { Workspace } from "../core/workspace.js";
import type { MountPrefixes } from "../core/zones.js";
import { WorkflowMachine } from "./machine.js";
import { parseMachineSpec } from "./spec-schema.js";

const SPEC_PATHS = { workflowYaml: "workflow.yaml", workflow: "WORKFLOW.md" };

/**
 * One table with both kinds of governed mount: `reference`, which a `mounts`
 * list opens, and `agent`, the authoring mount only a state's `authoring` key
 * does. The host serves both writable, so every refusal below is the spec's.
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

const LOOP = `
states:
  inspect:
    triggers: { manual: }
    authoring: read
    transitions:
      - to: improve
        description: Something to change.
  improve:
    authoring: read_write
    transitions:
      - to: report
        description: The change is written.
  report:
`;

describe("the authoring key", () => {
  it("accepts read and read_write on a state, and nothing else", () => {
    const state = (authoring: string) => ({ states: { a: { triggers: { manual: null }, authoring } } });
    expect(parseMachineSpec(state("read")).ok).toBe(true);
    expect(parseMachineSpec(state("read_write")).ok).toBe(true);
    expect(issuesOf(state("write"))).toContain(
      "unknown authoring access 'write' (expected 'read' or 'read_write')",
    );
  });

  it("is a state's key only: the spec root has none", () => {
    const root = { authoring: "read", states: { a: { triggers: { manual: null } } } };
    expect(issuesOf(root)).toContain("authoring");
  });

  it("answers each state from its own key", async () => {
    const machine = await machineFor(LOOP);
    expect(machine.authoringAccess("inspect")).toBe("read");
    expect(machine.authoringAccess("improve")).toBe("read_write");
    expect(machine.authoringAccess("report")).toBeUndefined();
    expect(machine.authoringAccess("nowhere")).toBeUndefined();
  });
});

describe("authoring mounts", () => {
  it("opens the authoring mount only in a state whose key asks for it", async () => {
    const machine = await machineFor(LOOP);
    expect(machine.enabledMounts("inspect", PREFIXES)).toEqual(["agent"]);
    expect(machine.enabledMounts("improve", PREFIXES)).toEqual(["agent"]);
    expect(machine.enabledMounts("report", PREFIXES)).toEqual([]);
  });

  it("writes only where the state's own key says read_write, whatever another state asks", async () => {
    const machine = await machineFor(LOOP);
    expect(machine.mountWritable("inspect", "agent", PREFIXES)).toBe(false);
    expect(machine.mountWritable("improve", "agent", PREFIXES)).toBe(true);
    expect(machine.mountWritable("report", "agent", PREFIXES)).toBe(false);
  });

  it("cannot write an authoring mount the host serves read-only", async () => {
    const machine = await machineFor(LOOP);
    const readOnly = { ...PREFIXES, writable: ["reference"] };
    expect(machine.enabledMounts("improve", readOnly)).toEqual(["agent"]);
    expect(machine.mountWritable("improve", "agent", readOnly)).toBe(false);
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
states:
  improve:
    triggers: { manual: }
    authoring: read_write
    mounts:
      allow: [reference]
`);
    expect(machine.enabledMounts("improve", PREFIXES)).toEqual(["reference", "agent"]);
  });

  it("loses to a denial like any other mount", async () => {
    const machine = await machineFor(`
states:
  improve:
    triggers: { manual: }
    authoring: read_write
    mounts:
      forbid: [agent]
`);
    expect(machine.enabledMounts("improve", PREFIXES)).toEqual([]);
    expect(machine.mountDenial("improve", "agent")).toBe("state");
  });

  it("opens nothing on a table that declares no authoring mount", async () => {
    const machine = await machineFor(LOOP);
    // A bare list is the governed names of a table with no authoring mount.
    expect(machine.enabledMounts("improve", ["reference", "agent"])).toEqual([]);
    const { authoring: _none, ...plain } = PREFIXES;
    expect(machine.enabledMounts("improve", plain)).toEqual([]);
    // `agent` is then an ordinary governed mount, written only where a grant asks.
    expect(machine.mountWritable("improve", "agent", plain)).toBe(false);
  });
});

describe("authoring mounts on runtime authority", () => {
  it("reaches the authoring mount where some state of the workflow asks for it", async () => {
    const machine = await machineFor(LOOP);
    expect(machine.workflowGrantedMounts(PREFIXES)).toEqual(["agent"]);
    expect(machine.workflowMountWritable("agent", PREFIXES)).toBe(true);
  });

  it("reads it only when every asking state says read", async () => {
    const machine = await machineFor(`
states:
  inspect:
    triggers: { manual: }
    authoring: read
`);
    expect(machine.workflowGrantedMounts(PREFIXES)).toEqual(["agent"]);
    expect(machine.workflowMountWritable("agent", PREFIXES)).toBe(false);
  });

  it("reaches none when no state asks, and none a forbid_always denies", async () => {
    const none = await machineFor(`
states:
  lookup:
    triggers: { manual: }
`);
    expect(none.workflowGrantedMounts(PREFIXES)).toEqual([]);
    const denied = await machineFor(`
mounts:
  forbid_always: [agent]
states:
  improve:
    triggers: { manual: }
    authoring: read_write
`);
    expect(denied.workflowGrantedMounts(PREFIXES)).toEqual([]);
    expect(denied.enabledMounts("improve", PREFIXES)).toEqual([]);
  });
});
