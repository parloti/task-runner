import { describe, expect, it, vi } from "vitest";

import type {
  Command,
  CompiledTask,
  RunnerConfig,
  TaskDefinition,
  TaskEvent,
  TaskId,
} from "#root";

import { compileGraph } from "#root";

const { updateGroupTiming } = await vi.importActual<
  typeof import("../../src/presentation/progress-model-timing")
>("../../src/presentation/progress-model-timing");
const { validationScope } = await vi.importActual<
  typeof import("../../src/presentation/progress-model-scopes")
>("../../src/presentation/progress-model-scopes");
const { ProgressModel } = await vi.importActual<
  typeof import("../../src/presentation/progress-model")
>("../../src/presentation/progress-model");

const taskId = (value: string): TaskId => value as TaskId;

const must = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error("missing fixture value");
  return value;
};

interface TaskSpec {
  readonly dependencies?: readonly string[];
  readonly id: string;
  readonly packagePath?: string;
  readonly run?: Command;
}

const commandTask = (spec: TaskSpec): CompiledTask => ({
  dependsOn: (spec.dependencies ?? []).map((id) => taskId(id)),
  id: taskId(spec.id),
  package: spec.packagePath ?? ".",
  ...(spec.run !== undefined && { run: spec.run }),
});

const event = (task: CompiledTask, status: TaskEvent["status"]): TaskEvent => ({
  package: task.package,
  status,
  taskId: task.id,
});

const shellTask = (command: string): TaskDefinition => ({
  run: { command, kind: "shell" },
});

interface CompileOptions {
  readonly packages?: RunnerConfig["packages"];
  readonly target?: string;
  readonly tasks: Readonly<Record<string, TaskDefinition>>;
}

const compileTasks = (
  options: CompileOptions,
): ReadonlyMap<TaskId, CompiledTask> =>
  compileGraph(
    { packages: options.packages ?? { ".": options.tasks }, version: 2 },
    options.target ?? "check",
  );

const runFixture: Command = { command: "b", kind: "shell" };

describe("progress scopes and timing", () => {
  it("updates group timing from scheduler events", () => {
    // Arrange
    const group = commandTask({ dependencies: ["build"], id: "check" });
    const command = commandTask({ id: "build" });
    const descendants = new Map([[group.id, new Set([command.id, group.id])]]);
    const started = new Map<TaskId, number>();
    const durations = new Map<TaskId, number>();
    // Act: a running command starts its owning group.
    updateGroupTiming(
      event(command, "running"),
      descendants,
      started,
      durations,
      1000,
    );
    // Assert
    expect(started.get(command.id)).toBe(1000);
    expect(started.get(group.id)).toBe(1000);
    // Act: a terminal group event freezes its duration.
    updateGroupTiming(
      event(group, "succeeded"),
      descendants,
      started,
      durations,
      1600,
    );
    // Assert
    expect(durations.get(group.id)).toBe(600);
  });

  it("identifies validation scopes for workspace groups", () => {
    // Arrange
    const validate = commandTask({
      dependencies: ["apps/web#build"],
      id: "validate:web",
      packagePath: "apps/web",
    });
    const dependency = commandTask({
      id: "build",
      packagePath: "apps/web",
      run: runFixture,
    });
    const other = commandTask({
      id: "build",
      packagePath: "apps/api",
      run: runFixture,
    });
    // Act & Assert
    expect(validationScope(validate, [dependency])).toBe("apps/web");
    expect(validationScope(validate, [dependency, other])).toBeUndefined();
    expect(
      validationScope(
        commandTask({
          id: "validate:web",
          packagePath: "apps/web",
          run: runFixture,
        }),
        [dependency],
      ),
    ).toBeUndefined();
    expect(validationScope(validate, [])).toBeUndefined();
    expect(
      validationScope(
        commandTask({
          dependencies: ["apps/web#build"],
          id: "other",
          packagePath: "apps/web",
        }),
        [dependency],
      ),
    ).toBeUndefined();
  });

  it("qualifies labels for ambiguous package suffixes", () => {
    // Arrange
    const graph = compileTasks({
      packages: {
        ".": { all: { dependsOn: ["apps/web#build", "libs/web#build"] } },
        "apps/web": { build: shellTask("web-build") },
        "libs/web": { build: shellTask("lib-build") },
      },
      target: "all",
      tasks: {},
    });
    const model = new ProgressModel(graph, "all", true, [
      ".",
      "apps/web",
      "libs/web",
    ]);
    const root = must(graph.get(taskId("all")));
    model.update(event(root, "running"));
    // Act
    const frame = model.frame(0);
    // Assert: colliding `web` suffixes render full package paths.
    expect(frame).toContain("apps/web");
    expect(frame).toContain("libs/web");
  });
});
