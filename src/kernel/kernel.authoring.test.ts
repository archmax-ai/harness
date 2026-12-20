import { describe, expect, it } from "vitest";
import { WorkflowMachine } from "../machine/machine.js";
import type { MountPrefixes } from "../core/mounts.js";
import type { MachineSpec } from "../machine/types.js";
import { decide } from "./kernel.js";

/**
 * A table whose authoring mount is `agent`, served writable, beside `reference`,
 * a governed mount a `mounts` list opens. What each state reaches of `agent` is
 * its own `authoring` key and nothing else.
 */
const MOUNTS: MountPrefixes = {
  dirs: ["skills", "reference", "agent"],
  files: [],
  writable: ["agent"],
  governed: ["reference", "agent"],
  authoring: ["agent"],
  unsearchable: [],
};

const SPEC: MachineSpec = {
  mounts: { allow_always: ["reference"] },
  states: {
    inspect: {
      triggers: { manual: null },
      authoring: "read",
      transitions: [{ to: "improve", description: "Something to change." }],
    },
    improve: { authoring: "read_write", transitions: [{ to: "report", description: "Written." }] },
    report: {},
  },
};

const call = (
  state: string,
  tool: string,
  args: Record<string, unknown>,
  origin?: "agent" | "script" | "runtime",
  spec: MachineSpec = SPEC,
) =>
  decide(
    WorkflowMachine.fromSpec(spec),
    { kind: "tool-call", state, tool, args, ...(origin ? { origin } : {}) },
    [],
    MOUNTS,
    {},
    [],
  );

const SPEC_FILE = "agent/workflows/order-lookup/workflow.yaml";

describe("decide — the authoring mount", () => {
  it("is closed in a state that carries no authoring key, and the refusal says which key opens it", () => {
    for (const tool of ["read_file", "ls", "glob", "grep"]) {
      const v = call("report", tool, { file_path: SPEC_FILE });
      expect(v.decision, tool).toBe("block");
      expect(v.ruleId, tool).toBe("mount.not-allowed");
    }
    const v = call("report", "read_file", { file_path: SPEC_FILE });
    expect(v.reason).toContain("state 'report' does not have");
    expect(v.reason).toContain("only a state whose spec says 'authoring' reaches it");
    expect(v.reason).toContain("Mounts available here: reference.");
  });

  it("reads where the state says authoring: read, and refuses the write there", () => {
    expect(call("inspect", "read_file", { file_path: SPEC_FILE }).decision).toBe("allow");
    expect(call("inspect", "ls", { path: "agent" }).decision).toBe("allow");
    const v = call("inspect", "write_file", { file_path: SPEC_FILE });
    expect(v.decision).toBe("block");
    expect(v.ruleId).toBe("mount.read-only");
    expect(v.reason).toContain("state 'inspect' may read but not write ('authoring: read')");
  });

  it("does not let another state's read_write widen a state that says read", () => {
    // `improve` asks to write; `inspect` said read, and read is what it has.
    expect(call("improve", "edit_file", { file_path: "agent/AGENTS.md" }).decision).toBe("allow");
    expect(call("inspect", "edit_file", { file_path: "agent/AGENTS.md" }).ruleId).toBe(
      "mount.read-only",
    );
  });

  it("writes where the state says authoring: read_write", () => {
    expect(call("improve", "write_file", { file_path: SPEC_FILE }).decision).toBe("allow");
    expect(call("improve", "write_file", { file_path: "agent/skills/triage/SKILL.md" }).decision).toBe(
      "allow",
    );
  });

  it("is opened by no mounts grant", () => {
    const spec: MachineSpec = {
      mounts: { allow_always: [{ mount: "agent", access: "read_write" }] },
      states: { lookup: { triggers: { manual: null }, mounts: { allow: ["agent"] } } },
    };
    const v = call("lookup", "read_file", { file_path: SPEC_FILE }, undefined, spec);
    expect(v.decision).toBe("block");
    expect(v.ruleId).toBe("mount.not-allowed");
  });

  it("loses to a denial, from the state or the workflow", () => {
    const spec: MachineSpec = {
      states: {
        improve: {
          triggers: { manual: null },
          authoring: "read_write",
          mounts: { forbid: ["agent"] },
        },
      },
    };
    const v = call("improve", "read_file", { file_path: SPEC_FILE }, undefined, spec);
    expect(v.ruleId).toBe("mount.forbidden");
  });

  it("holds a call on runtime authority to the state it is made for, whatever another state asks", () => {
    // `report` carries no key, though `inspect` and `improve` do: a `file` value it
    // sets names nothing of the workspace.
    const keyless = call("report", "read_file", { file_path: SPEC_FILE }, "runtime");
    expect(keyless.ruleId).toBe("mount.not-allowed");
    expect(keyless.reason).toContain("only a state whose spec says 'authoring' reaches it");
    expect(call("inspect", "read_file", { file_path: SPEC_FILE }, "runtime").decision).toBe("allow");
  });

  it("holds the runtime's write to the state's own key too", () => {
    const v = call("inspect", "write_file", { file_path: SPEC_FILE }, "runtime");
    expect(v.ruleId).toBe("mount.read-only");
    expect(v.reason).toContain("('authoring: read')");
    expect(call("improve", "write_file", { file_path: SPEC_FILE }, "runtime").decision).toBe("allow");
  });

  it("holds a call on runtime authority to the state's denial as well", () => {
    const spec: MachineSpec = {
      states: {
        improve: { triggers: { manual: null }, authoring: "read_write", mounts: { forbid: ["agent"] } },
      },
    };
    expect(call("improve", "read_file", { file_path: SPEC_FILE }, "runtime", spec).ruleId).toBe("mount.forbidden");
  });

  it("stays closed without the key on a table that lists the mount as authoring alone", () => {
    const handBuilt: MountPrefixes = { ...MOUNTS, governed: ["reference"] };
    const v = decide(
      WorkflowMachine.fromSpec(SPEC),
      { kind: "tool-call", state: "report", tool: "read_file", args: { file_path: SPEC_FILE } },
      [],
      handBuilt,
      {},
      [],
    );
    expect(v.ruleId).toBe("mount.not-allowed");
  });
});
