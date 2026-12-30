import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { BUNDLED_AUTHORING_SKILL_DIR } from "../env.js";
import { validateSpec } from "./spec.js";

/**
 * The skill is what an agent copies from, so what it shows has to hold against
 * the code: the skeleton validates, and a pointer from one file to another lands.
 */
const SKILL = join(BUNDLED_AUTHORING_SKILL_DIR, "archmax-harness");

const files = (readdirSync(SKILL, { recursive: true }) as string[])
  .filter((file) => file.endsWith(".md"))
  .map((file) => join(SKILL, file));

/** GitHub's anchor of a heading. */
const anchor = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");

function anchorsOf(file: string): Set<string> {
  const prose = readFileSync(file, "utf8").replace(/^```[\s\S]*?^```/gm, "");
  return new Set([...prose.matchAll(/^#+\s+(.*)$/gm)].map((match) => anchor(match[1]!)));
}

describe("the authoring skill", () => {
  const schema = readFileSync(join(SKILL, "references", "workflow-schema.md"), "utf8");
  const skeleton = parse(/^```yaml\n([\s\S]*?)^```/m.exec(schema)![1]!) as {
    states: Record<string, { type?: string }>;
  };

  it("opens the schema reference with a skeleton that validates clean", () => {
    expect(validateSpec(skeleton).diagnostics).toEqual([]);
  });

  it("shows every state type in the skeleton", () => {
    const types = Object.values(skeleton.states).map((state) => state.type ?? "agent");
    expect(new Set(types)).toEqual(new Set(["agent", "code", "human", "grader"]));
  });

  it("links only to files and headings that exist", () => {
    const broken: string[] = [];
    for (const file of files) {
      for (const [, target] of readFileSync(file, "utf8").matchAll(/\]\(((?!https?:)[^)\s]+)\)/g)) {
        const [path, hash] = target!.split("#") as [string, string?];
        const to = path ? resolve(dirname(file), path) : file;
        if (!files.includes(to) || (hash && !anchorsOf(to).has(hash))) {
          broken.push(`${relative(SKILL, file)}: ${target}`);
        }
      }
    }
    expect(broken).toEqual([]);
  });
});
