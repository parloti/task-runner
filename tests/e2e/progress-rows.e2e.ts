import { describe, expect, it, vi } from "vitest";

import type { Command, CompiledTask, TaskEvent, TaskId } from "#root";

import { CommandFailedError } from "#root";

type ProgressRow =
  import("../../src/presentation/progress-model-rendering").ProgressRow;
type ProgressRowState =
  import("../../src/presentation/progress-model-group-timing").ProgressRowState;

const { groupRealDuration, progressStatus } = await vi.importActual<
  typeof import("../../src/presentation/progress-model-group-timing")
>("../../src/presentation/progress-model-group-timing");
const { renderProgressRow } = await vi.importActual<
  typeof import("../../src/presentation/progress-model-rendering")
>("../../src/presentation/progress-model-rendering");
const { qualifiedTaskName } = await vi.importActual<
  typeof import("../../src/domain/task-name")
>("../../src/domain/task-name");

const taskId = (value: string): TaskId => value as TaskId;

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

const event = (
  task: CompiledTask,
  status: TaskEvent["status"],
  extra?: Partial<TaskEvent>,
): TaskEvent => ({ package: task.package, status, taskId: task.id, ...extra });

const runFixture: Command = { command: "b", kind: "shell" };

const row = (task: CompiledTask): ProgressRow => ({
  children: [],
  depth: 0,
  hidden: false,
  scope: ".",
  task,
});

const state = (overrides?: Partial<ProgressRowState>): ProgressRowState => ({
  commandDurations: new Map(),
  commandTasks: new Set([taskId("build"), taskId("check-build")]),
  events: new Map(),
  groupChildren: new Map(),
  groupDescendants: new Map(),
  groupDurations: new Map(),
  groupRealDurations: new Map(),
  packagePaths: ["."],
  started: new Map(),
  ...overrides,
});

describe("progress row rendering", () => {
  it("renders markers, durations, and cache notes per status", () => {
    // Arrange
    const task = commandTask({ id: "build", run: runFixture });
    const display = row(task);
    const statuses = [
      "blocked",
      "cached",
      "cancelled",
      "failed",
      "pending",
      "ready",
      "succeeded",
    ] as const;
    for (const status of statuses) {
      // Act
      const rowEvent = event(task, status, { durationMs: 5 });
      const rendered = renderProgressRow(
        display,
        0,
        undefined,
        state({ events: new Map([[task.id, rowEvent]]) }),
      );
      // Assert
      expect(rendered).toContain("build");
    }
    // Act: succeeded with a cache reason shows the note.
    const notedEvent = event(task, "succeeded", {
      cacheReason: "inputs-unchanged",
      durationMs: 5,
    });
    const noted = renderProgressRow(
      display,
      0,
      undefined,
      state({ events: new Map([[task.id, notedEvent]]) }),
    );
    // Assert
    expect(noted).toContain("not cached: inputs-unchanged");
  });

  it("matches failure log paths by task id, label, or skips them", () => {
    // Arrange
    const task = commandTask({
      id: "pkg#build",
      packagePath: "pkg",
      run: runFixture,
    });
    const display = row(task);
    const base = state({ packagePaths: [".", "pkg"] });
    // Act & Assert: matching taskId surfaces the log path.
    const byIdError = new CommandFailedError(
      "other",
      1,
      "/logs/by-id.log",
      undefined,
      task.id,
    );
    const byId = renderProgressRow(display, 0, undefined, {
      ...base,
      events: new Map([[task.id, event(task, "failed", { error: byIdError })]]),
    });
    expect(byId).toContain("log: /logs/by-id.log");
    // Act & Assert: matching label without taskId also surfaces it.
    const label = qualifiedTaskName(task, [".", "pkg"]);
    const byLabelError = new CommandFailedError(label, 1, "/logs/by-label.log");
    const byLabel = renderProgressRow(display, 0, undefined, {
      ...base,
      events: new Map([
        [task.id, event(task, "failed", { error: byLabelError })],
      ]),
    });
    expect(byLabel).toContain("log: /logs/by-label.log");
    // Act & Assert: unrelated failures and non-error values add nothing.
    const unrelatedError = new CommandFailedError(
      "elsewhere",
      1,
      "/logs/nope.log",
    );
    const unrelated = renderProgressRow(display, 0, undefined, {
      ...base,
      events: new Map([
        [task.id, event(task, "failed", { error: unrelatedError })],
      ]),
    });
    expect(unrelated).not.toContain("/logs/nope.log");
  });

  it("derives group real durations and waiting states", () => {
    // Arrange
    const group = commandTask({ dependencies: ["build"], id: "check" });
    const command = commandTask({ id: "build", run: runFixture });
    const display = row(group);
    const groupState = state({
      commandTasks: new Set([command.id]),
      groupChildren: new Map([[group.id, new Set([command.id])]]),
      groupDescendants: new Map([[group.id, new Set([command.id])]]),
      started: new Map([
        [command.id, 1000],
        [group.id, 1000],
      ]),
    });
    // Act & Assert: running command under a started group reports running.
    const runningEvents = new Map<TaskId, TaskEvent>([
      [command.id, event(command, "running")],
      [group.id, event(group, "running")],
    ]);
    const runningState = { ...groupState, events: runningEvents };
    expect(progressStatus(display, runningState)).toBe("running");
    const rendered = renderProgressRow(display, 0, undefined, runningState);
    expect(rendered).toContain("⧗");
    expect(rendered).toContain("∑");
    // Act & Assert: started group without a running command waits.
    const waitingEvents = new Map<TaskId, TaskEvent>([
      [group.id, event(group, "running")],
    ]);
    const waitingState = { ...groupState, events: waitingEvents };
    expect(progressStatus(display, waitingState)).toBe("waiting");
    // Act & Assert: frozen real durations win over recomputation.
    const frozen = {
      ...waitingState,
      groupRealDurations: new Map([[group.id, 42]]),
    };
    expect(groupRealDuration(group.id, Date.now(), frozen)).toBe(42);
    // Act & Assert: completed commands sum into the group duration.
    const completedEvents = new Map<TaskId, TaskEvent>([
      [command.id, event(command, "succeeded")],
    ]);
    const completed = {
      ...groupState,
      commandDurations: new Map([[command.id, 250]]),
      events: completedEvents,
    };
    expect(groupRealDuration(group.id, Date.now(), completed)).toBe(250);
  });
});
