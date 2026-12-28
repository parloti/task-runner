import { describe, expect, it, vi } from "vitest";

import type {
  Command,
  CompiledTask,
  RunnerConfig,
  TaskDefinition,
  TaskEvent,
  TaskId,
} from "#root";

import { CommandFailedError, compileGraph } from "#root";

const ESC = "\u{1B}";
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

const event = (
  task: CompiledTask,
  status: TaskEvent["status"],
  extra?: Partial<TaskEvent>,
): TaskEvent => ({ package: task.package, status, taskId: task.id, ...extra });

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

const graph = compileTasks({
  tasks: {
    build: shellTask("build-command"),
    check: { dependsOn: ["build", "lint"] },
    lint: shellTask("lint-command"),
  },
});
const build = must(graph.get(taskId("build")));
const check = must(graph.get(taskId("check")));
const lint = must(graph.get(taskId("lint")));

describe("progress model", () => {
  it("rejects missing targets and dependencies", () => {
    // Act & Assert
    expect(() => new ProgressModel(new Map(), "missing")).toThrow(
      "Missing progress target",
    );
    const broken = new Map<TaskId, CompiledTask>([
      [taskId("root"), commandTask({ dependencies: ["ghost"], id: "root" })],
    ]);
    expect(() => new ProgressModel(broken, "root")).toThrow(
      "Missing progress dependency",
    );
  });

  it("renders pending rows and derives the summary from events", () => {
    // Arrange
    const model = new ProgressModel(graph, "check");
    // Act & Assert: initial pending frame lists every command row.
    expect(model.frame(0)).toContain("check");
    expect(model.summary()).toContain("Tasks: 2");
    expect(model.summary()).toContain("pending: 2");
    // Act: a running group reveals its command rows.
    model.update(event(check, "running"));
    const initial = model.frame(0);
    expect(initial).toContain("build");
    expect(initial).toContain("lint");
    // Act: drive the scheduler lifecycle.
    for (const task of [build, lint]) {
      model.update(event(task, "ready"));
      model.update(event(task, "running"));
      model.update(
        event(task, "succeeded", {
          completedAt: "2026-01-01T00:00:00.000Z",
          durationMs: 1200,
        }),
      );
    }
    // Assert
    const done = model.frame(1);
    expect(done).toContain("last success: 2026-01-01T00:00:00.000Z");
    expect(done).toContain("1.2s");
    expect(model.summary()).toContain("succeeded: 2");
    // Act: group completion records real duration.
    model.update(event(check, "succeeded"));
    // Assert
    expect(model.frame(2)).toContain("∑");
    expect(model.summary()).toContain("succeeded: 2");
  });

  it("collapses finished groups unless collapse is disabled", () => {
    // Arrange
    const collapsed = new ProgressModel(graph, "check");
    const expanded = new ProgressModel(graph, "check", false);
    for (const model of [collapsed, expanded]) {
      model.update(event(build, "succeeded"));
      model.update(event(lint, "succeeded"));
      model.update(event(check, "succeeded"));
    }
    // Assert
    expect(collapsed.frame(0)).not.toContain("build");
    expect(expanded.frame(0)).toContain("build");
  });

  it("truncates frames beyond the row limit", () => {
    // Arrange
    const wide = compileTasks({
      tasks: {
        a: shellTask("a"),
        b: shellTask("b"),
        c: shellTask("c"),
        check: { dependsOn: ["a", "b", "c"] },
      },
    });
    const model = new ProgressModel(wide, "check");
    const group = must(wide.get(taskId("check")));
    model.update(event(group, "running"));
    // Act & Assert
    const frame = model.frame(0, { limit: 2 });
    expect(frame).toContain("more tasks");
  });

  it("prioritizes failed and running rows when truncating", () => {
    // Arrange
    const wide = compileTasks({
      tasks: {
        a: shellTask("a"),
        b: shellTask("b"),
        c: shellTask("c"),
        check: { dependsOn: ["a", "b", "c"] },
      },
    });
    const model = new ProgressModel(wide, "check");
    const group = must(wide.get(taskId("check")));
    model.update(event(group, "running"));
    const a = must(wide.get(taskId("a")));
    const b = must(wide.get(taskId("b")));
    const c = must(wide.get(taskId("c")));
    model.update(event(a, "succeeded"));
    model.update(event(b, "failed"));
    model.update(event(c, "running"));
    // Act
    const frame = model.frame(0, { limit: 2 });
    // Assert: the failed row survives the limit ahead of succeeded rows.
    expect(frame).toContain("b");
    expect(frame).toContain("more tasks");
  });

  it("shows waiting groups, cached notes, and failure log paths", () => {
    // Arrange
    const model = new ProgressModel(graph, "check");
    // Act: a started group with no running command renders as waiting.
    model.update(event(check, "running"));
    const waiting = model.frame(0);
    // Assert
    expect(waiting).toContain("…");
    // Act: cached success with a reason and a failed command with a log.
    model.update(event(build, "cached", { cacheReason: "fresh" }));
    const failure = new CommandFailedError(
      "lint",
      1,
      "/tmp/runner/logs/lint.log",
      undefined,
      taskId("lint"),
    );
    model.update(
      event(lint, "failed", {
        completedAt: "2026-01-01T00:00:01.000Z",
        error: failure,
      }),
    );
    model.update(event(check, "failed"));
    // Assert
    const rendered = model.frame(1);
    expect(rendered).toContain("log: /tmp/runner/logs/lint.log");
    expect(rendered).toContain("last success: 2026-01-01T00:00:01.000Z");
  });

  it("writes event lines for terminal non-interactive output", () => {
    // Arrange
    const model = new ProgressModel(graph, "check");
    // Act & Assert
    expect(model.eventLine(event(build, "pending"))).toBeUndefined();
    expect(model.eventLine(event(build, "ready"))).toBeUndefined();
    expect(model.eventLine(event(build, "succeeded"))).toContain("build");
    const unknown = commandTask({ id: "unknown" });
    expect(() => model.eventLine(event(unknown, "succeeded"))).toThrow(
      "Unknown progress task",
    );
    expect(() => {
      model.update(event(unknown, "succeeded"));
    }).toThrow("Unknown progress task");
  });

  it("annotates colored frames only when requested", () => {
    // Arrange
    const model = new ProgressModel(graph, "check");
    // Act & Assert
    expect(model.frame(0, { appearance: { color: true } })).toContain(
      `${ESC}[`,
    );
    expect(model.frame(0, { appearance: { color: false } })).not.toContain(
      `${ESC}[`,
    );
    expect(model.frame(0)).not.toContain(`${ESC}[`);
  });
});
