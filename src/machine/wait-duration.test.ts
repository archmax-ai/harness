import { describe, expect, it } from "vitest";
import { isWaitDurationShaped, parseWaitDuration } from "./wait-duration.js";

describe("parseWaitDuration", () => {
  it("reads a whole number and a unit as milliseconds", () => {
    expect(parseWaitDuration("500ms")).toBe(500);
    expect(parseWaitDuration("45s")).toBe(45_000);
    expect(parseWaitDuration("30m")).toBe(1_800_000);
    expect(parseWaitDuration("2h")).toBe(7_200_000);
    expect(parseWaitDuration("1d")).toBe(86_400_000);
  });

  it("ignores surrounding whitespace", () => {
    expect(parseWaitDuration("  1d  ")).toBe(86_400_000);
  });

  it("reads nothing the grammar does not spell", () => {
    for (const text of ["", "soon", "30", "m", "1.5h", "-5m", "30 m", "2w", "1h30m", "2026-08-13T09:00:00Z"]) {
      expect(parseWaitDuration(text), text).toBeUndefined();
    }
  });

  it("reads no zero span and no span too long to count", () => {
    expect(parseWaitDuration("0m")).toBeUndefined();
    expect(parseWaitDuration("99999999999999999999d")).toBeUndefined();
  });
});

describe("isWaitDurationShaped", () => {
  it("tells a duration that is not positive from text that is no duration", () => {
    expect(isWaitDurationShaped("0m")).toBe(true);
    expect(isWaitDurationShaped("30m")).toBe(true);
    expect(isWaitDurationShaped("soon")).toBe(false);
    expect(isWaitDurationShaped("2026-08-13")).toBe(false);
  });
});
