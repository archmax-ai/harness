import { describe, expect, it } from "vitest";
import { WorkflowMachine } from "../machine/machine.js";
import { redactStateListing } from "./state-listing.js";
import type { MountPrefixes } from "./zones.js";

/** A table that governs no mount: `data` is open in every state unless a list denies it. */
const MOUNTS: MountPrefixes = {
  dirs: ["skills", "data"],
  files: [],
  writable: [],
  governed: [],
  unsearchable: [],
};

const LISTING = ["/data (directory)", "/skills (directory)"].join("\n");

describe("redactStateListing", () => {
  it("hides a mount a state's own forbid denies, on a table that governs none", () => {
    const machine = WorkflowMachine.fromSpec({
      states: {
        a: {
          triggers: { manual: null },
          mounts: { forbid: ["data"] },
          transitions: [{ to: "b", description: "Test edge to b." }],
        },
        b: {},
      },
    });
    expect(redactStateListing(LISTING, "a", machine, [], MOUNTS)).toBe("/skills (directory)");
    expect(redactStateListing(LISTING, "b", machine, [], MOUNTS)).toBe(LISTING);
  });

  it("hides a mount the workflow denies everywhere", () => {
    const machine = WorkflowMachine.fromSpec({
      mounts: { forbid_always: ["data"] },
      states: { a: { triggers: { manual: null } } },
    });
    expect(redactStateListing(LISTING, "a", machine, [], MOUNTS)).toBe("/skills (directory)");
  });
});
