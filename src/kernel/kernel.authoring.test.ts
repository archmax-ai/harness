import { describe, expect, it } from "vitest";
import { WorkflowMachine } from "../machine/machine.js";
import type { MountPrefixes } from "../core/mounts.js";
import type { MachineSpec } from "../machine/types.js";
import { decide } from "./kernel.js";

/**
 * A table whose authoring mount is `agent`, served writable, beside `reference`,
 * a governed mount a `mounts` list opens. What a session reaches of `agent` is
 * its workflow's `authoring` key, less what a denial takes away.
 */
const MOUNTS: MountPrefixes = {
  dirs: ["skills", "reference", "agent"],
  files: [],
  writable: ["agent"],
  governed: ["reference", "agent"],
  authoring: ["agent"],
  unsearchable: [],
};

/** A workflow with this key, or none, whose `report` state denies the authoring mount. */
const specWith = (authoring?: "read" | "read_write"): MachineSpec => ({
  ...(authoring ? { authoring } : {}),
  mounts: { allow_always: ["reference"] },
  states: {
    improve: {
      triggers: { manual: null },
      transitions: [{ to: "report", description: "Written." }],
    },
    report: { mounts: { forbid: ["agent"] } },
  },
});

const READS = specWith("read");
const WRITES = specWith("read_write");
const KEYLESS = specWith();

const call = (
  spec: MachineSpec,
  state: string,
  tool: string,
  args: Record<string, unknown>,
  origin?: "agent" | "script" | "runtime",
  mounts: MountPrefixes = MOUNTS,
) =>
  decide(
    WorkflowMachine.fromSpec(spec),
    { kind: "tool-call", state, tool, args, ...(origin ? { origin } : {}) },
    [],
    mounts,
    {},
    [],
  );

const SPEC_FILE = "agent/workflows/order-lookup/workflow.yaml";

describe("decide — the authoring mount", () => {
  it("is closed in a workflow that carries no authoring key, and the refusal says which key opens it", () => {
    for (const tool of ["read_file", "ls", "glob", "grep"]) {
      const v = call(KEYLESS, "improve", tool, { file_path: SPEC_FILE });
      expect(v.decision, tool).toBe("block");
      expect(v.ruleId, tool).toBe("mount.not-allowed");
    }
    const v = call(KEYLESS, "improve", "read_file", { file_path: SPEC_FILE });
    expect(v.reason).toContain("state 'improve' does not have");
    expect(v.reason).toContain("only a workflow whose spec says 'authoring' reaches it");
    expect(v.reason).toContain("Mounts available here: reference.");
  });

  it("reads where the workflow says authoring: read, and refuses the write", () => {
    expect(call(READS, "improve", "read_file", { file_path: SPEC_FILE }).decision).toBe("allow");
    expect(call(READS, "improve", "ls", { path: "agent" }).decision).toBe("allow");
    const v = call(READS, "improve", "write_file", { file_path: SPEC_FILE });
    expect(v.decision).toBe("block");
    expect(v.ruleId).toBe("mount.read-only");
    expect(v.reason).toContain("state 'improve' may read but not write ('authoring: read')");
  });

  it("writes where the workflow says authoring: read_write", () => {
    expect(call(WRITES, "improve", "write_file", { file_path: SPEC_FILE }).decision).toBe("allow");
    expect(call(WRITES, "improve", "edit_file", { file_path: "agent/AGENTS.md" }).decision).toBe("allow");
    expect(
      call(WRITES, "improve", "write_file", { file_path: "agent/skills/triage/SKILL.md" }).decision,
    ).toBe("allow");
  });

  it("is opened by no mounts grant", () => {
    const spec: MachineSpec = {
      mounts: { allow_always: [{ mount: "agent", access: "read_write" }] },
      states: { lookup: { triggers: { manual: null }, mounts: { allow: ["agent"] } } },
    };
    for (const origin of ["agent", "runtime"] as const) {
      const v = call(spec, "lookup", "read_file", { file_path: SPEC_FILE }, origin);
      expect(v.decision, origin).toBe("block");
      expect(v.ruleId, origin).toBe("mount.not-allowed");
    }
  });

  it("loses to a denial, from the state or the workflow", () => {
    expect(call(WRITES, "report", "read_file", { file_path: SPEC_FILE }).ruleId).toBe("mount.forbidden");
    const denied: MachineSpec = { ...WRITES, mounts: { forbid_always: ["agent"] } };
    for (const origin of ["agent", "runtime"] as const) {
      expect(call(denied, "improve", "read_file", { file_path: SPEC_FILE }, origin).ruleId, origin).toBe(
        "mount.forbidden",
      );
    }
  });

  it("holds a call on runtime authority to the workflow's key", () => {
    const keyless = call(KEYLESS, "improve", "read_file", { file_path: SPEC_FILE }, "runtime");
    expect(keyless.ruleId).toBe("mount.not-allowed");
    expect(keyless.reason).toContain("Only a workflow whose spec says 'authoring' reaches it");
    expect(call(READS, "improve", "read_file", { file_path: SPEC_FILE }, "runtime").decision).toBe("allow");
    const write = call(READS, "improve", "write_file", { file_path: SPEC_FILE }, "runtime");
    expect(write.ruleId).toBe("mount.read-only");
    expect(write.reason).toContain("('authoring: read')");
    expect(call(WRITES, "improve", "write_file", { file_path: SPEC_FILE }, "runtime").decision).toBe("allow");
  });

  it("stays closed without the key on a table that lists the mount as authoring alone", () => {
    const handBuilt: MountPrefixes = { ...MOUNTS, governed: ["reference"] };
    for (const origin of ["agent", "runtime"] as const) {
      const v = call(KEYLESS, "improve", "read_file", { file_path: SPEC_FILE }, origin, handBuilt);
      expect(v.ruleId, origin).toBe("mount.not-allowed");
    }
  });
});
