import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { RunnerConfig, TaskId } from "#root";

import { compileGraph, executeGraph, runTasks } from "#root";

const { nestedErrors, normalizeExecutionError } = await vi.importActual<
  typeof import("../../src/domain/execution-errors")
>("../../src/domain/execution-errors");
const { qualifiedTaskName, taskName } = await vi.importActual<
  typeof import("../../src/domain/task-name")
>("../../src/domain/task-name");
const { taskReference } = await vi.importActual<
  typeof import("../../src/domain/task-reference")
>("../../src/domain/task-reference");

/**
 * Remove a fixture directory with bounded Windows cleanup retries.
 * @param directory Temporary fixture directory to remove.
 * @example `cleanup(directory)` releases an isolated test workspace.
 */
function cleanup(directory: string): void {
  rmSync(directory, {
    force: true,
    maxRetries: 10,
    recursive: true,
    retryDelay: 100,
  });
}

/**
 * Create a temporary directory with a caller-supplied raw configuration.
 * @param config JSON value written to `task-runner.json`.
 * @returns The fixture directory.
 * @example `configFixture(config)` isolates one validation scenario.
 */
function configFixture(config: unknown): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "runner-e2e-edge-"));
  writeFileSync(
    path.join(directory, "task-runner.json"),
    JSON.stringify(config),
  );
  return directory;
}

const taskId = (value: string): TaskId => value as TaskId;

describe("task references and labels", () => {
  it("validates package paths and local task names", () => {
    // Act & Assert
    expect(taskReference(".", "build")).toBe("build");
    expect(taskReference("apps/web", "build")).toBe("apps/web#build");
    expect(() => taskReference(".", "")).toThrow("Invalid local task name");
    expect(() => taskReference(".", "  ")).toThrow("Invalid local task name");
    expect(() => taskReference(".", "a#b")).toThrow("Invalid local task name");
    expect(() => taskReference("bad#pkg", "x")).toThrow("Invalid package path");
  });

  it("formats readable task names for display", () => {
    // Arrange
    const npmTask = {
      dependsOn: [],
      id: taskId("apps/web#build"),
      package: "apps/web",
      run: { kind: "npm", script: "build" } as const,
    };
    const shellTask = {
      dependsOn: [],
      id: taskId("apps/web#validation:lint"),
      package: "apps/web",
      run: { command: "lint", kind: "shell" } as const,
    };
    const groupTask = {
      dependsOn: [],
      id: taskId("apps/web#check"),
      package: "apps/web",
    };
    // Act & Assert
    expect(taskName(npmTask)).toBe("build");
    expect(taskName(shellTask)).toBe("lint");
    expect(taskName(groupTask)).toBe("check");
    expect(qualifiedTaskName(npmTask, [".", "apps/web"])).toBe("web:build");
    expect(qualifiedTaskName(npmTask, [".", "apps/web", "libs/web"])).toBe(
      "apps/web:build",
    );
  });
});

describe("nested error traversal", () => {
  it("flattens aggregates and causes without duplicates", () => {
    // Arrange
    const leaf = new Error("leaf");
    const middle = new Error("middle", { cause: leaf });
    const aggregate = new AggregateError([middle, leaf], "batch");
    // Act
    const flattened = [...nestedErrors(aggregate)];
    // Assert: each error appears once despite being reachable twice.
    expect(flattened).toEqual([aggregate, middle, leaf]);
  });

  it("bounds deep cause chains and self-references", () => {
    // Arrange
    let deep: Error = new Error("bottom");
    for (let index = 0; index < 12; index++)
      deep = new Error(`level-${String(index)}`, { cause: deep });
    const cyclic = new Error("cyclic");
    Reflect.set(cyclic, "cause", cyclic);
    // Act
    const deepList = [...nestedErrors(deep)];
    const cyclicList = [...nestedErrors(cyclic)];
    // Assert
    expect(deepList.length).toBeLessThanOrEqual(9);
    expect(deepList.at(-1)).toBeInstanceOf(Error);
    expect(cyclicList).toEqual([cyclic]);
    expect([...nestedErrors("plain string")]).toEqual(["plain string"]);
  });

  it("normalizes non-Error rejections while preserving Error instances", () => {
    // Act & Assert
    const original = new Error("original");
    expect(normalizeExecutionError(original)).toBe(original);
    const wrapped = normalizeExecutionError("closed");
    expect(wrapped).toBeInstanceOf(Error);
    expect(wrapped.cause).toBe("closed");
  });
});

describe("graph compilation edge cases", () => {
  it("rejects circular task dependencies", async () => {
    // Arrange
    const directory = configFixture({
      packages: {
        ".": {
          a: { dependsOn: ["b"] },
          b: { dependsOn: ["a"] },
          check: { dependsOn: ["a"] },
        },
      },
      version: 2,
    });
    try {
      // Act & Assert
      await expect(runTasks("check", { cwd: directory })).rejects.toThrow(
        "Circular task dependency",
      );
    } finally {
      cleanup(directory);
    }
  });

  it("rejects subtasks outside configuration version 3", () => {
    // Arrange: bypass schema validation to reach graph policy directly.
    const config: RunnerConfig = {
      packages: {
        ".": {
          build: { run: { command: "x", kind: "shell" } },
          check: { subtasks: ["build"] },
        },
      },
      version: 2,
    };
    // Act & Assert
    expect(() => compileGraph(config, "check")).toThrow(
      "subtasks requires configuration version 3",
    );
  });

  it("rejects graphs that cannot make progress", async () => {
    // Arrange
    const config: RunnerConfig = {
      packages: {
        ".": { check: { run: { command: "unused", kind: "shell" } } },
      },
      version: 2,
    };
    const graph = compileGraph(config, "check");
    // Act & Assert: the scheduler rejects invalid concurrency up front.
    await expect(
      executeGraph(graph, () => Promise.resolve(), { concurrency: 0 }),
    ).rejects.toThrow("Concurrency must be a positive integer");
  });

  it("records cache store failures without losing the run result", async () => {
    // Arrange
    const config: RunnerConfig = {
      packages: {
        ".": {
          check: {
            cache: { inputs: ["input.txt"] },
            run: { command: "true", kind: "shell" },
          },
        },
      },
      version: 2,
    };
    const graph = compileGraph(config, "check");
    // Act
    const result = await executeGraph(graph, () => Promise.resolve(), {
      cache: {
        lookup: () => Promise.resolve({ hit: false, reason: "not-recorded" }),
        store: () => Promise.reject(new Error("disk full")),
      },
      concurrency: 1,
    });
    // Assert
    expect(result.success).toBe(false);
    expect(result.errors.map(String)).toContain("Error: disk full");
  });
});

describe("scheduler guards", () => {
  it("rejects invalid dynamic concurrency limits", async () => {
    // Arrange
    const config: RunnerConfig = {
      packages: { ".": { check: { run: { command: "x", kind: "shell" } } } },
      version: 2,
    };
    const graph = compileGraph(config, "check");
    // Act & Assert
    await expect(
      executeGraph(graph, () => Promise.resolve(), {
        concurrency: 2,
        concurrencyController: {
          currentConcurrency: 0,
          maxConcurrency: 4,
          revision: 0,
          waitForChange: () => Promise.resolve(),
        },
      }),
    ).rejects.toThrow("Dynamic concurrency must be a positive integer");
  });

  it("selects the configured package containing the working directory", async () => {
    // Arrange
    const directory = configFixture({
      packages: {
        "apps/web": {
          check: { run: { command: `node -e "void 0"`, kind: "shell" } },
        },
      },
      version: 2,
    });
    try {
      // Act & Assert: the root is not inside any configured package.
      await expect(runTasks("check", { cwd: directory })).rejects.toThrow(
        "no configured package",
      );
      // Act & Assert: the nested package directory resolves its own tasks.
      const nested = path.join(directory, "apps", "web");
      mkdirSync(nested, { recursive: true });
      const result = await runTasks("check", { cwd: nested });
      expect(result.success).toBe(true);
    } finally {
      cleanup(directory);
    }
  });
});
