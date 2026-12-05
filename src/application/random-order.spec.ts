import { describe, expect, it, vi } from "vitest";

import type { RunnerConfig } from "../domain";

import { compileGraph } from "../domain";
import { executeGraph } from "./execute";
import { randomOrder } from "./random-order";

describe("randomOrder", () => {
  it("returns every item exactly once without mutating the input", () => {
    // Arrange
    const items = ["a", "b", "c", "d", "e"];
    // Act
    const ordered = randomOrder(items);
    // Assert
    expect(ordered).toHaveLength(items.length);
    expect(new Set(ordered)).toEqual(new Set(items));
    expect(items).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("varies the produced order across runs", () => {
    // Arrange
    const orders = new Set<string>();
    // Act
    for (let run = 0; run < 25; run++)
      orders.add(randomOrder(["a", "b", "c", "d", "e", "f"]).join(","));
    // Assert
    expect(orders.size).toBeGreaterThan(1);
  });

  it("preserves undefined and duplicate items", () => {
    // Arrange
    const items = ["a", undefined, "a"];
    // Act
    const ordered = randomOrder(items);
    // Assert
    expect(ordered).toHaveLength(items.length);
    expect(ordered.filter((item) => item === "a")).toHaveLength(2);
    expect(ordered).toContain(undefined);
  });

  it("handles empty and single-item inputs", () => {
    // Arrange & Act & Assert
    expect(randomOrder([])).toEqual([]);
    expect(randomOrder(["only"])).toEqual(["only"]);
  });
});

const randomPlan: RunnerConfig = {
  packages: {
    ".": {
      all: { dependsOn: ["first", "second", "joined"] },
      first: { run: { command: "first", kind: "shell" } },
      joined: { dependsOn: ["first", "second"] },
      second: { run: { command: "second", kind: "shell" } },
    },
  },
  version: 2,
};

/**
 * Record command admission order for the shared random-order graph.
 * @param random Whether to admit ready tasks in random order.
 * @returns Executed task IDs in admission order.
 * @example `admissionOrder(false)` returns deterministic graph order.
 */
async function admissionOrder(random: boolean): Promise<string[]> {
  const calls: string[] = [];
  await executeGraph(
    compileGraph(randomPlan, "all"),
    (task) => {
      calls.push(task.id);
      return Promise.resolve();
    },
    { concurrency: 1, random },
  );
  return calls;
}

describe("random ready-task admission", () => {
  it("restores deterministic graph order when random is false", async () => {
    // Arrange & Act
    const calls = await admissionOrder(false);
    // Assert
    expect(calls).toEqual(["first", "second"]);
  });

  it("shuffles ready tasks without bypassing dependencies", async () => {
    // Arrange
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      // Act
      const calls = await admissionOrder(true);
      // Assert
      expect(calls).toEqual(["second", "first"]);
    } finally {
      random.mockRestore();
    }
  });

  it("defaults to random admission order", async () => {
    // Arrange
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const calls: string[] = [];
    try {
      // Act
      const result = await executeGraph(
        compileGraph(randomPlan, "all"),
        (task) => {
          calls.push(task.id);
          return Promise.resolve();
        },
        { concurrency: 1 },
      );
      // Assert
      expect(result.success).toBe(true);
      expect(calls).toEqual(["second", "first"]);
    } finally {
      random.mockRestore();
    }
  });
});
