import { PassThrough } from "node:stream";
import { make } from "ts-brand";
import { describe, expect, it, vi } from "vitest";

import type { CompiledTask, TaskEvent, TaskId } from "#root";

interface ProgressModule {
  TerminalProgress: new (
    output: NodeJS.WritableStream,
    interactive: boolean,
    collapse?: boolean,
    maxTasks?: number,
  ) => {
    start: (graph: ReadonlyMap<TaskId, CompiledTask>, target: string) => void;
    stop: () => void;
    update: (event: TaskEvent) => void;
  };
}

const { TerminalProgress } = await vi.importActual<ProgressModule>(
  "../../src/presentation/progress",
);

const id = make<TaskId>()("check");
const graph = new Map<TaskId, CompiledTask>([
  [
    id,
    { dependsOn: [], id, package: ".", run: { kind: "npm", script: "check" } },
  ],
]);

describe("terminal progress lifecycle", () => {
  it("rejects updates after an interactive run is stopped", () => {
    // Arrange
    const output = new PassThrough();
    const progress = new TerminalProgress(output, true, false, 100);
    progress.start(graph, id);
    progress.stop();

    // Act & Assert
    expect(() => {
      progress.update({ package: ".", status: "succeeded", taskId: id });
    }).toThrow("Interactive progress has not started");
  });
});
