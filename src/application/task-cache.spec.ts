import { make } from "ts-brand";
import { describe, expect, it, vi } from "vitest";

import type { CompiledTask, TaskId } from "../domain";
import type { ExecutionCache } from "./task-cache";

import { prepareCachedTasks } from "./task-cache";

const id = make<TaskId>();

const commandTask = (name: string): CompiledTask => ({
  dependsOn: [],
  id: id(name),
  package: ".",
  run: { command: name, kind: "shell" },
});

const groupTask = (
  name: string,
  dependsOn: readonly string[],
): CompiledTask => ({
  cache: { inputs: ["src/**/*"] },
  dependsOn: dependsOn.map((member) => id(member)),
  id: id(name),
  package: ".",
});

const missingCache: ExecutionCache = {
  lookup: vi.fn(() => Promise.resolve({ hit: false as const, reason: "miss" })),
  store: vi.fn(() => Promise.resolve(undefined)),
};

describe("cached task members", () => {
  it("visits shared members once when collecting a cache scope", async () => {
    // Arrange
    const shared = commandTask("shared");
    const left: CompiledTask = {
      dependsOn: [id("shared")],
      id: id("left"),
      package: ".",
    };
    const right: CompiledTask = {
      dependsOn: [id("shared")],
      id: id("right"),
      package: ".",
    };
    const outer = groupTask("outer", ["left", "right"]);
    const graph = new Map<TaskId, CompiledTask>([
      [left.id, left],
      [outer.id, outer],
      [right.id, right],
      [shared.id, shared],
    ]);

    // Act
    await prepareCachedTasks(graph, missingCache);

    // Assert
    expect(missingCache.lookup).toHaveBeenCalledWith(outer, [
      outer,
      left,
      shared,
      right,
    ]);
  });

  it("rejects cache scopes whose members are missing from the graph", async () => {
    // Arrange
    const outer = groupTask("scope", ["missing"]);
    const graph = new Map<TaskId, CompiledTask>([[outer.id, outer]]);

    // Act & Assert
    await expect(prepareCachedTasks(graph, missingCache)).rejects.toThrow(
      "Missing cache dependency: missing",
    );
  });
});
