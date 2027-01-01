import { describe, expect, it } from "vitest";
import { machineStateSchema, parseMachineSpec } from "./spec-schema.js";

/**
 * Strict keys are the capability this schema adds. `workflow.yaml` previously had
 * none: a misspelled `transtions:` silently produced a terminal state, and a
 * removed field ran ignored, doing nothing of what its author intended, with no
 * diagnostic naming it.
 */
const MINIMAL = {
  states: { start: { triggers: { manual: null }, transitions: [{ to: "done", description: "Test edge to done." }] }, done: null },
};

function issuesFor(spec: unknown): { path: string; message: string }[] {
  const result = parseMachineSpec(spec);
  return result.ok ? [] : result.issues;
}

describe("strict keys", () => {
  it("accepts a minimal spec, with a bare terminal state", () => {
    const result = parseMachineSpec(MINIMAL);
    expect(result.ok).toBe(true);
    // A bare `done:` is YAML null; it reads as an empty state, not a rejection.
    if (result.ok) expect(result.spec.states?.done).toEqual({});
  });

  it("rejects a misspelled key, naming the key and the state it is on", () => {
    const issues = issuesFor({
      states: { start: { triggers: { manual: null }, transtions: [{ to: "done" }] }, done: null },
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("states.start");
    expect(issues[0]?.message).toContain('Unrecognized key: "transtions"');
  });

  it("rejects settings.sub_workflows, now the dispatcher's configuration", () => {
    const issues = issuesFor({ ...MINIMAL, settings: { sub_workflows: { max_depth: 2 } } });
    expect(issues[0]?.path).toBe("settings");
    expect(issues[0]?.message).toContain('Unrecognized key: "sub_workflows"');
  });

  it("rejects a transition's unknown key, naming its index", () => {
    const issues = issuesFor({
      states: { start: { triggers: { manual: null }, transitions: [{ to: "done", on: "x", description: "Test edge to done." }] }, done: null },
    });
    expect(issues[0]?.path).toBe("states.start.transitions.0");
    expect(issues[0]?.message).toContain('Unrecognized key: "on"');
  });

  it("rejects an unknown key at the spec root", () => {
    const issues = issuesFor({ ...MINIMAL, entry: "start" });
    expect(issues[0]?.path).toBe("");
    expect(issues[0]?.message).toContain('Unrecognized key: "entry"');
  });

  /**
   * The agent is disclosed the active state's edges and nothing else of the graph,
   * so a blank description hands it a bare slug and asks it to route. One message
   * covers every way of not writing one; the path names the edge.
   */
  describe("a transition's description", () => {
    /** `start` → `lookup` with `value` as the edge's description and `lookup` carrying `instructions`. */
    const withDescription = (value: unknown, instructions?: string) =>
      issuesFor({
        states: {
          start: {
            triggers: { manual: null },
            transitions: [
              { to: "done", description: "The question is answered." },
              value === undefined ? { to: "lookup" } : { to: "lookup", description: value },
            ],
          },
          lookup: instructions === undefined ? null : { instructions },
          done: null,
        },
      });
    const UNDESCRIBED = [
      ["absent", undefined],
      ["empty", ""],
      ["whitespace only", " \n "],
    ] as const;

    it.each(UNDESCRIBED)("is rejected when %s on one of several edges, naming the edge", (_label, value) => {
      for (const instructions of [undefined, "Look the order up by its id."]) {
        const issues = withDescription(value, instructions);
        expect(issues).toHaveLength(1);
        expect(issues[0]?.path).toBe("states.start.transitions.1.description");
        expect(issues[0]?.message).toContain("'start' has 2 transitions");
        // The message says what to write, not just that something is missing.
        expect(issues[0]?.message).toContain("Say when to take it");
      }
    });

    it("is rejected when not a string", () => {
      const issues = withDescription(42, "Look the order up by its id.");
      expect(issues).toHaveLength(1);
      expect(issues[0]?.path).toBe("states.start.transitions.1.description");
      expect(issues[0]?.message).toContain("must be a string");
    });

    it("is required on a human or code state's edges, even a single one", () => {
      const issues = issuesFor({
        states: {
          start: { triggers: { manual: null }, type: "code", script: "scripts/start.js", transitions: [{ to: "review" }] },
          review: { type: "human", instructions: "Approve or send back.", transitions: [{ to: "done" }] },
          done: null,
        },
      });
      expect(issues.map((issue) => issue.path)).toEqual([
        "states.start.transitions.0.description",
        "states.review.transitions.0.description",
      ]);
    });

    it("accepts a described edge", () => {
      expect(withDescription("Look it up.")).toEqual([]);
    });
  });

  /**
   * An agent state's lone edge into another agent state has nothing to choose
   * and no condition but the state's own instructions, so it may go without a
   * description; anywhere else the description is what someone decides by.
   */
  describe("a lone undescribed edge", () => {
    /** `start` (an agent state, with `instructions`) whose only edge leads to `next`. */
    const lone = (next: Record<string, unknown> | null, start: Record<string, unknown> = {}) =>
      issuesFor({
        states: {
          start: {
            triggers: { manual: null },
            instructions: "Draft the reply.",
            transitions: [{ to: "next" }],
            ...start,
          },
          next,
          done: null,
        },
      });
    const only = (issues: { path: string; message: string }[], path: string) => {
      expect(issues).toHaveLength(1);
      expect(issues[0]?.path).toBe(path);
      return issues[0]!.message;
    };

    it.each([
      ["absent", undefined],
      ["empty", ""],
      ["whitespace only", " \n "],
    ] as const)("is accepted into an agent state when %s", (_label, description) => {
      const edge = description === undefined ? { to: "next" } : { to: "next", description };
      expect(lone({ instructions: "Send it." }, { transitions: [edge] })).toEqual([]);
      // A terminal agent state, and one declared bare, are agent states too.
      expect(lone(null, { transitions: [edge] })).toEqual([]);
    });

    it("is refused out of a state with no instructions: it has no condition to wait for", () => {
      const message = only(lone({ instructions: "Send it." }, { instructions: " " }), "states.start.transitions.0.description");
      expect(message).toContain("'start' declares no instructions");
      expect(message).toContain("Give 'start' instructions, or say when to take this edge");
    });

    it.each([
      ["human", { type: "human", instructions: "Approve it.", transitions: [{ to: "done", description: "Approve." }] }, "a person's decision"],
      ["grader", { type: "grader", instructions: "Judge it.", transitions: [{ to: "done", description: "Good." }] }, "a grader's check"],
      ["code", { type: "code", script: "scripts/check.js", transitions: [{ to: "done", description: "Fine." }] }, "a code state's check"],
    ] as const)("is refused into a %s state, which it hands the session to", (type, next, handedTo) => {
      const message = only(lone({ ...next }), "states.start.transitions.0.description");
      expect(message).toContain(`'next' is a ${type} state, so this edge hands the session to ${handedTo}`);
      expect(message).toContain("Say what must be ready for it");
    });

    it("is refused back into its own state", () => {
      const message = only(lone({ instructions: "Send it." }, { transitions: [{ to: "start" }] }), "states.start.transitions.0.description");
      expect(message).toContain("leads back into 'start' itself");
    });

    it.each([
      ["human", { type: "human", instructions: "Approve it." }, "label of the person's button"],
      ["grader", { type: "grader", instructions: "Judge it." }, "chooses its edge by the descriptions"],
      ["code", { type: "code", script: "scripts/start.js" }, "its script routes"],
    ] as const)("is refused out of a %s state, even into an agent state", (_type, start, says) => {
      const message = only(lone({ instructions: "Send it." }, { ...start }), "states.start.transitions.0.description");
      expect(message).toContain(says);
    });
  });

  it("rejects the retired policy block: denial is declared beside the grant", () => {
    const issues = issuesFor({ ...MINIMAL, policy: { forbid_tools: ["archmax_eval"] } });
    expect(issues[0]?.path).toBe("");
    expect(issues[0]?.message).toContain('Unrecognized key: "policy"');
  });

  it("rejects the retired root skills ceiling", () => {
    const issues = issuesFor({ ...MINIMAL, skills: { allow: ["order-data"] } });
    expect(issues[0]?.path).toBe("skills");
    expect(issues[0]?.message).toContain('Unrecognized key: "allow"');
  });

  it("rejects a root governance key on a state, and a state key at the root", () => {
    const onState = issuesFor({
      states: { start: { triggers: { manual: null }, tools: { allow_always: ["read_file"] } } },
    });
    expect(onState[0]?.path).toBe("states.start.tools");
    expect(onState[0]?.message).toContain('Unrecognized key: "allow_always"');

    const atRoot = issuesFor({ ...MINIMAL, skills: { forbid: ["order-data"] } });
    expect(atRoot[0]?.path).toBe("skills");
    expect(atRoot[0]?.message).toContain('Unrecognized key: "forbid"');
  });

  it("accepts the four governance keys in their own positions", () => {
    expect(
      issuesFor({
        tools: { allow_always: ["read_file"], forbid_always: [{ tool: "*", paths: ["logs/**"] }] },
        skills: { allow_always: ["order-data"], forbid_always: ["refund-policy"] },
        mounts: { allow_always: ["reference"], forbid_always: ["catalogs/uk"] },
        states: {
          start: {
            triggers: { manual: null },
            tools: { allow: ["write_file"], forbid: [{ tool: "read_file", paths: ["secrets/**"] }] },
            skills: { allow: ["order-enrichment"], forbid: ["order-data"] },
            mounts: { allow: ["catalogs/eu"], forbid: ["reference"] },
          },
        },
      }),
    ).toEqual([]);
  });

  it("rejects the mounts ceiling spelling: there is one mounts model", () => {
    const issues = issuesFor({ ...MINIMAL, mounts: { allow: ["reference"] } });
    expect(issues[0]?.path).toBe("mounts");
    expect(issues[0]?.message).toContain('Unrecognized key: "allow"');
  });

  it("rejects a root mounts key on a state", () => {
    const issues = issuesFor({
      states: { start: { triggers: { manual: null }, mounts: { allow_always: ["reference"] } } },
    });
    expect(issues[0]?.path).toBe("states.start.mounts");
    expect(issues[0]?.message).toContain('Unrecognized key: "allow_always"');
  });
});

/**
 * The one slot for host data the SDK never reads. It exists so a host can keep an
 * authoring UI's canvas state — and, on a state, a node's own position, which
 * shares the node's identity instead of sitting in a slug-keyed side table. The
 * tests below pin both halves of the contract: the block is accepted at each of
 * its two positions and preserved, and nothing else about the root loosened to
 * make room for it.
 */
describe("host metadata", () => {
  const CANVAS = { zoom: 1.2, pan: { x: 0, y: 40 } };

  it("accepts a root metadata block and preserves it key for key", () => {
    const result = parseMachineSpec({ ...MINIMAL, metadata: CANVAS });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.spec.metadata).toEqual(CANVAS);
  });

  it("accepts a metadata block on a state and preserves it", () => {
    const result = parseMachineSpec({
      states: { start: { triggers: { manual: null }, metadata: { x: 120, y: 340 } } },
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.spec.states.start?.metadata).toEqual({ x: 120, y: 340 });
  });

  // Loose, not unchecked: the contents are the host's business, but the slot is
  // still a mapping, so a scalar there is an authoring mistake worth naming.
  it("rejects a metadata block that is not a mapping", () => {
    const issues = issuesFor({ ...MINIMAL, metadata: "left" });
    expect(issues[0]?.path).toBe("metadata");
  });

  // The slot is one named key at each position, not an opening.
  it.each([
    ["another root key", { ...MINIMAL, layout: {} }, "", "layout"],
    [
      "another state key",
      { states: { start: { triggers: { manual: null }, position: {} } } },
      "states.start",
      "position",
    ],
  ])("still rejects %s", (_label, spec, path, key) => {
    const issues = issuesFor(spec);
    expect(issues[0]?.path).toBe(path);
    expect(issues[0]?.message).toContain(`Unrecognized key: "${key}"`);
  });

  // The retired spelling gets no special treatment: the schema keeps no memory
  // of a name it used to have, so `editor` reads as the typo it now is.
  it("reports the retired editor key as an ordinary unrecognized key", () => {
    const issues = issuesFor({ ...MINIMAL, editor: { nodes: {} } });
    expect(issues[0]?.path).toBe("");
    expect(issues[0]?.message).toContain(`Unrecognized key: "editor"`);
    expect(issues[0]?.message).not.toContain("metadata");
  });
});

/**
 * An allow entry's `source` names where the tool came from, for the host that
 * authored it. The SDK never reads it, so it constrains the value no further
 * than "a string".
 */
describe("allow-entry source", () => {
  const withSource = (source: unknown) => ({
    states: { start: { triggers: { manual: null }, tools: { allow: [{ tool: "search", source }] } } },
  });

  it.each(["ap", "platform", "activepieces", "mcp"])("accepts %s", (source) => {
    const result = parseMachineSpec(withSource(source));
    expect(result.ok).toBe(true);
    if (result.ok) {
      const entry = result.spec.states?.start?.tools?.allow?.[0];
      expect(typeof entry === "object" && entry?.source).toBe(source);
    }
  });

  it("still rejects a non-string source", () => {
    const issues = issuesFor(withSource(3));
    expect(issues.length).toBeGreaterThan(0);
  });
});

/**
 * Every step of a workflow is a state, so the `before`/`after` hook slots and the
 * root `extensions` block that registered custom hook kinds are gone. The schema
 * keeps no memory of them: a leftover reads as the unrecognized key it now is,
 * naming the path — the same error any typo gets, not a special-cased message.
 */
describe("retired hook slots", () => {
  it.each([
    ["before", { script: "hooks/check.js" }],
    ["after", { rubric: { instructions: "judge the tone" } }],
    ["after", { webhook: "https://example.test/h" }],
  ])("rejects a leftover '%s:' on a state, naming the state", (key, hook) => {
    const issues = issuesFor({
      states: {
        start: { triggers: { manual: null }, [key]: hook, transitions: [{ to: "done", description: "Test edge to done." }] },
        done: null,
      },
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("states.start");
    expect(issues[0]?.message).toContain(`Unrecognized key: "${key}"`);
  });

  it("rejects a leftover hook slot on a human state too", () => {
    const issues = issuesFor({
      states: {
        start: { triggers: { manual: null }, transitions: [{ to: "review", description: "Hand off." }] },
        review: {
          type: "human",
          instructions: "Approve it.",
          after: { rubric: { instructions: "review it" } },
          transitions: [{ to: "done", description: "Approve." }],
        },
        done: null,
      },
    });
    expect(issues[0]?.path).toBe("states.review");
    expect(issues[0]?.message).toContain(`Unrecognized key: "after"`);
  });

  it("rejects the root extensions block", () => {
    const issues = issuesFor({ ...MINIMAL, extensions: { hooks: ["webhook"] } });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("");
    expect(issues[0]?.message).toContain(`Unrecognized key: "extensions"`);
  });

  it("rejects a root rubrics block: grading is a grader state", () => {
    const issues = issuesFor({ ...MINIMAL, rubrics: { tone: { instructions: "tone" } } });
    expect(issues[0]?.path).toBe("");
    expect(issues[0]?.message).toContain(`Unrecognized key: "rubrics"`);
  });
});

/** The four state types, and nothing else under `type`. */
describe("state types", () => {
  it.each(["agent", "human", "grader", "code"])("accepts type '%s'", (type) => {
    const result = machineStateSchema.safeParse({
      type,
      ...(type === "code" ? { script: "scripts/check.js" } : {}),
    });
    expect(result.success).toBe(true);
  });

  it("rejects an unknown type, naming the four it accepts", () => {
    const issues = issuesFor({
      states: { start: { triggers: { manual: null }, type: "judge" } },
    });
    expect(issues[0]?.path).toBe("states.start.type");
    expect(issues[0]?.message).toBe(
      "unknown state type 'judge' (expected 'agent', 'human', 'grader' or 'code')",
    );
  });
});

/**
 * A code state *is* its script, so where the script lives is a property of the
 * *shape*: confined to the workflow's own `scripts/` directory, segment by
 * segment, so no caller can skip the check. Which state may carry the key is a
 * document-level rule, because it depends on the state's `type`.
 */
describe("code-state scripts", () => {
  const codeState = (script: unknown) => ({
    states: {
      start: {
        triggers: { manual: null },
        type: "code",
        script,
        transitions: [{ to: "done", description: "The request is in order." }],
      },
      done: null,
    },
  });

  it.each(["scripts/a.js", "scripts/x/b.mjs"])("accepts %s", (path) => {
    const result = parseMachineSpec(codeState(path));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.spec.states.start?.script).toBe(path);
  });

  it.each([
    ["hooks/a.js", "the retired hooks directory"],
    ["scripts/../a.js", "a climb out of scripts/"],
    ["scripts/x/../../a.js", "a deeper climb out of scripts/"],
    ["/scripts/a.js", "an absolute path"],
    ["scripts/a.ts", "a TypeScript source"],
    ["skills/order-data/scripts/run.js", "a skill bundle's script"],
  ])("refuses %s (%s), at the key", (path) => {
    const issues = issuesFor(codeState(path));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("states.start.script");
    expect(issues[0]?.message).toContain("inside 'scripts/' ending in .js or .mjs");
    expect(issues[0]?.message).toContain("no '..'");
  });

  it("refuses a script that is not a string", () => {
    const issues = issuesFor(codeState({ file: "scripts/a.js" }));
    expect(issues[0]?.path).toBe("states.start.script");
    expect(issues[0]?.message).toContain("must be a workflow-relative path string");
  });

  it("requires a script on a code state", () => {
    const issues = issuesFor({
      states: {
        start: { triggers: { manual: null }, type: "code", transitions: [{ to: "done", description: "Done." }] },
        done: null,
      },
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("states.start.script");
    expect(issues[0]?.message).toContain("Code state 'start' declares no 'script'");
    expect(issues[0]?.message).toContain("scripts/start.js");
  });

  it.each([
    ["an untyped (agent)", undefined, "agent"],
    ["an agent", "agent", "agent"],
    ["a human", "human", "human"],
    ["a grader", "grader", "grader"],
  ])("refuses a script on %s state, naming its type", (_label, type, named) => {
    const issues = issuesFor({
      states: {
        start: {
          triggers: { manual: null },
          ...(type ? { type } : {}),
          instructions: "Decide.",
          script: "scripts/check.js",
          transitions: [{ to: "done", description: "Done." }],
        },
        done: null,
      },
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("states.start.script");
    expect(issues[0]?.message).toContain("only a code state runs");
    expect(issues[0]?.message).toContain(`type '${named}'`);
  });
});

/**
 * A `skills.allow` entry is a slug or the spec does not load: one mis-authored
 * line used to be dropped silently, which switched a grant off without a word.
 */
describe("skill slugs", () => {
  it("rejects a non-slug skills entry, naming its index", () => {
    const issues = issuesFor({
      ...MINIMAL,
      skills: { allow_always: ["order-data", 7, "skills/order-data/**"] },
    });
    expect(issues.map((issue) => issue.path)).toEqual([
      "skills.allow_always.1",
      "skills.allow_always.2",
    ]);
    expect(issues[0]?.message).toContain("is not a skill slug: 7");
    expect(issues[1]?.message).toContain("'skills/order-data/**' is not a skill slug");
  });

  it("rejects a scalar where a list belongs", () => {
    const issues = issuesFor({ ...MINIMAL, skills: { allow_always: "order-data" } });
    expect(issues).toEqual([
      { path: "skills.allow_always", message: "must be a list of skill slugs" },
    ]);
  });

  /**
   * A mounts entry names a mount, not a path pattern: a glob would read as a
   * grant over part of a mount, which is what `tools.allow` is for.
   */
  it("rejects a glob-shaped mounts entry, naming its index", () => {
    const issues = issuesFor({
      ...MINIMAL,
      states: { start: { triggers: { manual: null }, mounts: { allow: ["reference/**"] } } },
    });
    expect(issues.map((issue) => issue.path)).toEqual(["states.start.mounts.allow.0"]);
    expect(issues[0]?.message).toContain("'reference/**' is not a mount name");
  });

  it("rejects a leading slash, a trailing slash, a '..' segment and a non-string", () => {
    const issues = issuesFor({
      ...MINIMAL,
      mounts: { allow_always: ["/reference", "reference/", "a/../b", 7] },
    });
    expect(issues.map((issue) => issue.path)).toEqual([
      "mounts.allow_always.0",
      "mounts.allow_always.1",
      "mounts.allow_always.2",
      "mounts.allow_always.3",
    ]);
    expect(issues[3]?.message).toContain("must be a mount name");
    expect(issues[3]?.message).toContain("got 7");
  });

  it("accepts a nested mount name and a file mount name", () => {
    expect(issuesFor({ ...MINIMAL, mounts: { allow_always: ["catalogs/eu", "AGENTS.md"] } })).toEqual(
      [],
    );
  });

  it("rejects a scalar where a mounts list belongs", () => {
    const issues = issuesFor({ ...MINIMAL, mounts: { allow_always: "reference" } });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("mounts.allow_always");
    expect(issues[0]?.message).toContain("must be a list of mount names");
  });

  /**
   * The second half of a mount grant: which states see it, and what they may do
   * there. The bare name keeps meaning "the posture the host declared".
   */
  it("accepts a grant entry naming its access, in either position", () => {
    expect(
      issuesFor({
        mounts: { allow_always: [{ mount: "shared", access: "read_write" }, "reference"] },
        states: {
          start: {
            triggers: { manual: null },
            mounts: { allow: [{ mount: "shared", access: "read" }, { mount: "catalogs/eu" }] },
          },
        },
      }),
    ).toEqual([]);
  });

  it("rejects an unknown access, naming the two it accepts", () => {
    const issues = issuesFor({
      ...MINIMAL,
      mounts: { allow_always: [{ mount: "shared", access: "write" }] },
    });
    expect(issues[0]?.path).toBe("mounts.allow_always.0");
    expect(issues[0]?.message).toContain("read | read_write");
  });

  it("rejects an unknown key on a grant entry", () => {
    const issues = issuesFor({
      ...MINIMAL,
      mounts: { allow_always: [{ mount: "shared", write: true }] },
    });
    expect(issues[0]?.path).toBe("mounts.allow_always.0");
  });

  it("takes a name only in a forbid list: a denial has no access to qualify", () => {
    const issues = issuesFor({
      ...MINIMAL,
      mounts: { forbid_always: [{ mount: "shared", access: "read" }] },
    });
    expect(issues[0]?.path).toBe("mounts.forbid_always.0");
    expect(issues[0]?.message).toContain("is not a mount name");
  });

  it("leaves an unknown trigger-declaration key to the lint", () => {
    const result = parseMachineSpec({
      states: { start: { triggers: { chat: { somethingHostSpecific: true } } } },
    });
    expect(result.ok).toBe(true);
  });
});

/**
 * The rules that need the whole document, reported by the key an author has to
 * find.
 */
describe("document-level rules", () => {
  it("names the transition and the state a dangling target sits on", () => {
    const issues = issuesFor({
      states: { start: { triggers: { manual: null }, transitions: [{ to: "ghost", description: "Test edge to ghost." }] } },
    });
    expect(issues).toEqual([
      {
        path: "states.start.transitions.0.to",
        message: "State 'start' transitions to undefined state 'ghost'",
      },
    ]);
  });

  it("requires exactly one manual start state", () => {
    expect(issuesFor({ states: { a: {} } })[0]?.message).toContain("no start state");
    const two = issuesFor({ states: { a: { triggers: { manual: null } }, b: { triggers: { manual: null } } } });
    expect(two[0]?.path).toBe("states");
    expect(two[0]?.message).toContain("Multiple states declare trigger 'manual' (a, b)");
  });

  it("accepts a model id at the root and on a state", () => {
    const result = parseMachineSpec({
      settings: { model: "small-model" },
      states: { start: { triggers: { manual: null }, model: "large-model" } },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.spec.settings?.model).toBe("small-model");
      expect(result.spec.states?.start?.model).toBe("large-model");
    }
  });

  it("rejects an empty model id at either position", () => {
    expect(issuesFor({ ...MINIMAL, settings: { model: "  " } })[0]?.path).toBe("settings.model");
    const stateIssues = issuesFor({
      states: { start: { triggers: { manual: null }, model: "" } },
    });
    expect(stateIssues[0]?.path).toBe("states.start.model");
    expect(stateIssues[0]?.message).toContain("non-empty");
  });

  it("accepts a model with its connection and reasoning effort, and keeps it as written", () => {
    const model = { id: "large-model", connection: "reviews", reasoningEffort: "high" };
    const result = parseMachineSpec({
      settings: { model },
      states: { start: { triggers: { manual: null }, model: { id: "small-model" } } },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.spec.settings?.model).toEqual(model);
      expect(result.spec.states?.start?.model).toEqual({ id: "small-model" });
    }
  });

  it.each([
    ["a sampling knob", { id: "small-model", temperature: 0.2 }, "'temperature'"],
    ["a credential", { id: "small-model", apiKey: "secret" }, "'apiKey'"],
    ["no id", { connection: "reviews" }, "'id'"],
  ])("rejects a model mapping with %s, naming it and what belongs to the assembly", (_case, model, named) => {
    const issues = issuesFor({ states: { start: { triggers: { manual: null }, model } } });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("states.start.model");
    expect(issues[0]?.message).toContain("must be a model id string");
    expect(issues[0]?.message).toContain("assembly's configuration");
    expect(issues[0]?.message).toContain(named);
  });

  it("rejects a blank connection at its own path", () => {
    const issues = issuesFor({ ...MINIMAL, settings: { model: { id: "small-model", connection: " " } } });
    expect(issues).toEqual([{ path: "settings.model.connection", message: "must be a non-empty string" }]);
  });

  it("rejects a non-string model id", () => {
    const issues = issuesFor({ ...MINIMAL, settings: { model: 3 } });
    expect(issues[0]?.path).toBe("settings.model");
    expect(issues[0]?.message).toContain("must be a model id string");
  });

  it("rejects a context bound in settings: summarisation is Deep Agents' own", () => {
    const issues = issuesFor({ ...MINIMAL, settings: { context: { limit: 60_000, keep: 15_000 } } });
    expect(issues[0]?.path).toBe("settings");
    expect(issues[0]?.message).toContain('Unrecognized key: "context"');
  });

  it("accepts settings.wholeGraph as a boolean only", () => {
    expect(issuesFor({ ...MINIMAL, settings: { wholeGraph: true } })).toEqual([]);
    expect(issuesFor({ ...MINIMAL, settings: { wholeGraph: "yes" } })[0]?.path).toBe("settings.wholeGraph");
  });

  it("reports a malformed guard reference by its entry", () => {
    const issues = issuesFor({
      states: {
        start: { triggers: { manual: null }, tools: { allow: [{ tool: "send", args: { to: ["${{}}"] } }] } },
      },
    });
    expect(issues[0]?.path).toBe("states.start.tools.allow.0");
    expect(issues[0]?.message).toContain("not a valid variable reference");
  });
});

describe("typed trigger signatures", () => {
  const withTrigger = (decl: unknown) => ({ states: { a: { triggers: { manual: decl } } } });
  const declarationIssues = (decl: unknown) => issuesFor(withTrigger(decl));

  it("accepts a typed entry beside a bare one", () => {
    const result = parseMachineSpec(
      withTrigger({
        description: "Refund one order and report the amount.",
        requires: ["order_id", { name: "due", type: "date", description: "The day the refund is due." }],
        returns: [{ name: "total", type: "number" }, { name: "remark" }],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it("refuses an unknown type, naming the entry and the accepted types", () => {
    const [issue, ...rest] = declarationIssues({ requires: [{ name: "amount", type: "float" }] });
    expect(rest).toEqual([]);
    expect(issue?.path).toBe("states.a.triggers.manual.requires.0");
    expect(issue?.message).toContain("Entry 'amount'");
    expect(issue?.message).toContain('"float"');
    expect(issue?.message).toContain(
      "string, integer, number, boolean, date, date-time, object, array or file",
    );
  });

  it("accepts a file entry in requires and in returns", () => {
    const result = parseMachineSpec(
      withTrigger({
        requires: [{ name: "invoice", type: "file", description: "The invoice to reconcile." }],
        returns: [{ name: "report", type: "file" }],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it("refuses an unknown entry key, naming the entry and the key", () => {
    const [issue, ...rest] = declarationIssues({
      returns: [{ name: "amount", type: "number", default: 0 }],
    });
    expect(rest).toEqual([]);
    expect(issue?.path).toBe("states.a.triggers.manual.returns.0");
    expect(issue?.message).toContain("Entry 'amount' declares 'default'");
    expect(issue?.message).toContain("'name', 'type', 'description' and the rules 'format', 'pattern'");
    expect(issue?.message).toContain("'accept' and 'maxSize' only");
  });

  it("refuses an entry naming no variable", () => {
    const [issue] = declarationIssues({ requires: [{ type: "string" }] });
    expect(issue?.path).toBe("states.a.triggers.manual.requires.0");
    expect(issue?.message).toContain("needs a 'name'");
  });

  it("refuses an invalid name in the object spelling, at the name", () => {
    const [issue] = declarationIssues({ requires: [{ name: "Order Id" }] });
    expect(issue?.path).toBe("states.a.triggers.manual.requires.0.name");
    expect(issue?.message).toContain("'Order Id' is not a valid run-variable name");
  });

  it("refuses an empty entry description", () => {
    const [issue] = declarationIssues({ requires: [{ name: "due", description: "  " }] });
    expect(issue?.path).toBe("states.a.triggers.manual.requires.0.description");
    expect(issue?.message).toContain("'description' must be a non-empty string");
  });

  it("counts one name in both spellings as a duplicate", () => {
    const [issue, ...rest] = declarationIssues({ returns: ["total", { name: "total", type: "number" }] });
    expect(rest).toEqual([]);
    expect(issue?.path).toBe("states.a.triggers.manual.returns.1");
    expect(issue?.message).toBe("'total' is listed more than once.");
  });

  it("refuses the reserved returns in the object spelling too", () => {
    const issues = declarationIssues({ returns: [{ name: "trigger" }, { name: "title", type: "string" }] });
    expect(issues.map((i) => i.path)).toEqual([
      "states.a.triggers.manual.returns.0",
      "states.a.triggers.manual.returns.1",
    ]);
  });

  it("words a malformed list for both spellings", () => {
    const [issue] = declarationIssues({ requires: "order_id" });
    expect(issue?.message).toContain("must be a list of run-variable names");
    expect(issue?.message).toContain("{ name, type?, description? }");
    expect(issue?.message).not.toContain("names the contract only");
  });

  it("refuses an empty trigger description, naming the trigger", () => {
    const [issue, ...rest] = declarationIssues({ description: "  " });
    expect(rest).toEqual([]);
    expect(issue?.path).toBe("states.a.triggers.manual.description");
    expect(issue?.message).toContain("non-empty string");
  });

  it("reports the identical messages through validateSpec, as archmax validate does", async () => {
    const { validateSpec } = await import("./validate-spec.js");
    for (const decl of [
      { requires: [{ name: "amount", type: "float" }] },
      { returns: [{ name: "amount", default: 0 }] },
      { returns: ["total", { name: "total" }] },
      { requires: "order_id" },
      { description: "" },
    ]) {
      const expected = declarationIssues(decl);
      expect(validateSpec(withTrigger(decl)).schema.map((d) => ({ path: d.field, message: d.message }))).toEqual(
        expected,
      );
    }
  });
});

describe("rules on signature entries", () => {
  const withEntry = (entry: unknown) => ({ states: { a: { triggers: { manual: { requires: [entry] } } } } });
  const entryIssues = (entry: unknown) => issuesFor(withEntry(entry));
  const AT = "states.a.triggers.manual.requires.0";

  it("loads every rule on every type that takes it", () => {
    const entries = [
      { name: "customer_email", type: "string", format: "email" },
      { name: "website", type: "string", format: "url" },
      { name: "phone", type: "string", format: "phone" },
      { name: "order_id", type: "string", pattern: "^A-[0-9]+$", minLength: 3, maxLength: 24 },
      { name: "priority", type: "string", enum: ["low", "normal", "high"] },
      { name: "note", type: "string", maxLength: 2000, content: "markdown" },
      { name: "quantity", type: "integer", minimum: 1, maximum: 100 },
      { name: "ratio", type: "number", minimum: 0.5, maximum: 1.5 },
      { name: "due", type: "date", minimum: "today", maximum: "2027-12-31" },
      { name: "starts_at", type: "date-time", minimum: "now", maximum: "2027-01-01T00:00:00Z" },
      { name: "tags", type: "array", minItems: 1, maxItems: 10 },
      { name: "invoice", type: "file", accept: [".pdf", ".png"], maxSize: "10MB" },
    ];
    const result = parseMachineSpec({
      states: { a: { triggers: { manual: { requires: entries, returns: [{ name: "contact", type: "string", format: "email" }] } } } },
    });
    expect(result.ok).toBe(true);
  });

  it("refuses a rule on a type that does not take it, naming the entry and the key", () => {
    for (const [entry, rule, types] of [
      [{ name: "quantity", type: "integer", format: "email" }, "format", "string"],
      [{ name: "flag", type: "boolean", minimum: 1 }, "minimum", "integer, number, date and date-time"],
      [{ name: "note", type: "string", minItems: 1 }, "minItems", "array"],
      [{ name: "tags", type: "array", maxLength: 3 }, "maxLength", "string"],
      [{ name: "path", type: "string", accept: [".pdf"] }, "accept", "file"],
      [{ name: "doc", type: "object", maxSize: 10 }, "maxSize", "file"],
    ] as const) {
      const [issue, ...rest] = entryIssues(entry);
      expect(rest, rule).toEqual([]);
      expect(issue?.path).toBe(`${AT}.${rule}`);
      expect(issue?.message).toBe(`Entry '${entry.name}' declares '${rule}', which applies to ${types} entries only.`);
    }
  });

  it("refuses a rule on an untyped entry", () => {
    const [issue] = entryIssues({ name: "note", maxLength: 10 });
    expect(issue?.path).toBe(`${AT}.maxLength`);
    expect(issue?.message).toContain("Entry 'note' declares 'maxLength', but has no 'type'");
  });

  it("refuses format together with pattern", () => {
    const [issue, ...rest] = entryIssues({ name: "contact", type: "string", format: "email", pattern: "@acme\\." });
    expect(rest).toEqual([]);
    expect(issue?.path).toBe(`${AT}.pattern`);
    expect(issue?.message).toContain("Entry 'contact' declares both 'format' and 'pattern'");
  });

  it("refuses a pattern that does not compile, is not linear or is too long, quoting the engine", () => {
    const cases: [string, string][] = [
      ["[a-", "missing closing ]"],
      ["(?=a)b", "(?="],
      ["(?<!a)b", "error parsing regexp"],
      ["(a)\\1", "\\1"],
      ["(?i)abc", "a JSON Schema validator cannot read it"],
      ["a".repeat(1001), "over the limit of 1000"],
    ];
    for (const [pattern, quoted] of cases) {
      const [issue, ...rest] = entryIssues({ name: "order_id", type: "string", pattern });
      expect(rest, pattern).toEqual([]);
      expect(issue?.path).toBe(`${AT}.pattern`);
      expect(issue?.message).toContain("Entry 'order_id' declares a 'pattern' that cannot be used");
      expect(issue?.message).toContain(quoted);
    }
  });

  it("refuses inconsistent bounds, naming the entry and the key", () => {
    const cases: [Record<string, unknown>, string, string][] = [
      [{ type: "string", minLength: 5, maxLength: 3 }, "minLength", "above 'maxLength' 3"],
      [{ type: "integer", minimum: 10, maximum: 1 }, "minimum", "above 'maximum' 1"],
      [{ type: "date", minimum: "2026-12-01", maximum: "2026-11-01" }, "minimum", "above 'maximum'"],
      [
        { type: "date-time", minimum: "2026-11-01T12:00:00+02:00", maximum: "2026-11-01T09:00:00Z" },
        "minimum",
        "above 'maximum'",
      ],
      [{ type: "array", minItems: 3, maxItems: 2 }, "minItems", "above 'maxItems' 2"],
      [{ type: "array", minItems: -1 }, "minItems", "not a non-negative integer"],
      [{ type: "string", maxLength: 2.5 }, "maxLength", "not a non-negative integer"],
      [{ type: "string", enum: [] }, "enum", "an empty 'enum'"],
      [{ type: "string", enum: ["a", "a"] }, "enum", `lists "a" more than once`],
      [{ type: "file", accept: [] }, "accept", "an empty 'accept'"],
      [{ type: "file", accept: [".pdf", ".PDF"] }, "accept", `lists ".PDF" more than once`],
      [{ type: "file", accept: ["pdf"] }, "accept", "not a file extension"],
      [{ type: "file", accept: [".tar.gz"] }, "accept", "not a file extension"],
      [{ type: "file", maxSize: "10 MB" }, "maxSize", "not a size in bytes"],
      [{ type: "file", maxSize: -1 }, "maxSize", "not a size in bytes"],
      [{ type: "date", minimum: "tomorrow" }, "minimum", "must be a date (YYYY-MM-DD"],
      [{ type: "date", maximum: "2026-02-30" }, "maximum", "must be a date (YYYY-MM-DD"],
      [{ type: "date-time", minimum: "2026-11-01T09:00:00" }, "minimum", "an RFC 3339 date-time"],
      [{ type: "integer", minimum: "1" }, "minimum", "must be a number"],
    ];
    for (const [rules, key, says] of cases) {
      const [issue, ...rest] = entryIssues({ name: "v", ...rules });
      expect(rest, JSON.stringify(rules)).toEqual([]);
      expect(issue?.path, JSON.stringify(rules)).toBe(`${AT}.${key}`);
      expect(issue?.message, JSON.stringify(rules)).toContain("Entry 'v'");
      expect(issue?.message, JSON.stringify(rules)).toContain(says);
    }
  });

  it("allows a symbolic bound beside a literal one in any order", () => {
    expect(entryIssues({ name: "due", type: "date", minimum: "2030-01-01", maximum: "today" })).toEqual([]);
  });

  it("refuses an unknown format or content, naming the entry", () => {
    const [format] = entryIssues({ name: "x", type: "string", format: "fax" });
    expect(format?.message).toContain("Entry 'x'");
    expect(format?.message).toContain("'format' must be one of email, url or phone");
    const [content] = entryIssues({ name: "x", type: "string", content: "rtf" });
    expect(content?.message).toContain("'content' must be one of text, markdown or html");
  });

  it("caps no length: platform policy is not the SDK's", () => {
    expect(entryIssues({ name: "body", type: "string", maxLength: 1_000_000 })).toEqual([]);
  });

  it("reports the identical messages through validateSpec, as archmax validate does", async () => {
    const { validateSpec } = await import("./validate-spec.js");
    for (const entry of [
      { name: "quantity", type: "integer", format: "email" },
      { name: "x", type: "string", pattern: "(?=a)b" },
      { name: "x", type: "string", minLength: 5, maxLength: 3 },
    ]) {
      const expected = entryIssues(entry);
      expect(validateSpec(withEntry(entry)).schema.map((d) => ({ path: d.field, message: d.message }))).toEqual(
        expected,
      );
    }
  });
});

describe("a state's locks", () => {
  const spec = (states: Record<string, unknown>) => ({
    states: {
      start: { triggers: { manual: null }, transitions: [{ to: "done", description: "Test edge to done." }] },
      done: null,
      ...states,
    },
  });

  it("loads a state owning variables, guarded or not", () => {
    expect(issuesFor(spec({ start: { triggers: { manual: null }, locks: ["order_id", "summary"] } }))).toEqual([]);
  });

  it("refuses a variable owned by two states, naming both", () => {
    const issues = issuesFor(spec({ start: { triggers: { manual: null }, locks: ["order_id"] }, done: { locks: ["order_id"] } }));
    expect(issues).toEqual([
      expect.objectContaining({ message: expect.stringMatching(/'order_id' is owned by more than one state \('start', 'done'\)/) }),
    ]);
  });

  it("refuses the reserved variables and a name listed twice", () => {
    const messages = issuesFor(spec({ start: { triggers: { manual: null }, locks: ["trigger", "title", "a", "a"] } })).map((i) => i.message);
    expect(messages).toEqual([
      "State 'start' cannot own the reserved variable 'trigger'",
      "State 'start' cannot own the reserved variable 'title'",
      "State 'start' lists 'a' in 'locks' twice",
    ]);
  });

  it("refuses locks on a human state", () => {
    const issues = issuesFor(
      spec({
        start: { triggers: { manual: null }, transitions: [{ to: "review", description: "Hand it over." }] },
        review: { type: "human", locks: ["x"], transitions: [{ to: "done", type: "approve", description: "Approve." }] },
      }),
    );
    expect(issues.map((i) => i.message)).toContain("State 'review' is a human state, which makes no tool calls, so it cannot own variables");
  });
});
