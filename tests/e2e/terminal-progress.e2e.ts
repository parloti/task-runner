import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import type {
  CompiledTask,
  RunnerConfig,
  TaskDefinition,
  TaskEvent,
  TaskId,
} from "#root";

import { compileGraph } from "#root";

const { TerminalProgress } = await vi.importActual<
  typeof import("../../src/presentation/progress")
>("../../src/presentation/progress");
const taskId = (value: string): TaskId => value as TaskId;

const must = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error("missing fixture value");
  return value;
};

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

const event = (
  task: CompiledTask,
  status: TaskEvent["status"],
  extra?: Partial<TaskEvent>,
): TaskEvent => ({ package: task.package, status, taskId: task.id, ...extra });

interface CapturedOutput {
  readonly stream: NodeJS.WritableStream & { columns?: number; rows?: number };
  text(): string;
}

interface CaptureOptions {
  readonly columns?: number;
  readonly rows?: number;
}

interface FakeInput {
  readonly input: PassThrough & {
    isRaw: boolean;
    isTTY: boolean;
    setRawMode: (mode: boolean) => unknown;
  };
  readonly setRawMode: ReturnType<typeof vi.fn>;
}

/**
 * Create an in-memory writable stream that records every chunk written.
 * @param options Optional terminal dimensions exposed to renderers.
 * @returns The stream plus accumulated output helpers.
 * @example `captureOutput({ rows: 10, columns: 40 })` simulates a terminal.
 */
function captureOutput(options?: CaptureOptions): CapturedOutput {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: unknown, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  }) as NodeJS.WritableStream & { columns?: number; rows?: number };
  if (options?.rows !== undefined) stream.rows = options.rows;
  if (options?.columns !== undefined) stream.columns = options.columns;
  return { stream, text: () => chunks.join("") };
}

/**
 * Create a fake TTY input stream for scroll-view tests.
 * @returns The stream plus its raw-mode spy for assertions.
 * @example `const { input, setRawMode } = fakeInput()` feeds escape sequences.
 */
function fakeInput(): FakeInput {
  const setRawMode = vi.fn();
  const input = new PassThrough() as PassThrough & {
    isRaw: boolean;
    isTTY: boolean;
    setRawMode: (mode: boolean) => unknown;
  };
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = setRawMode as (mode: boolean) => unknown;
  return { input, setRawMode };
}

const terminalGraph = compileTasks({
  tasks: { build: shellTask("build-command"), check: { dependsOn: ["build"] } },
});
const terminalBuild = must(terminalGraph.get(taskId("build")));
const terminalCheck = must(terminalGraph.get(taskId("check")));

describe("terminal progress", () => {
  it("requires start before updates, summary, or repeated starts", () => {
    // Arrange
    const output = captureOutput();
    const progress = new TerminalProgress(output.stream, false);
    // Act & Assert
    expect(() => progress.summary()).toThrow("Progress has not started");
    expect(() => {
      progress.update(event(terminalBuild, "succeeded"));
    }).toThrow("Progress has not started");
    progress.start(terminalGraph, "check");
    expect(() => {
      progress.start(terminalGraph, "check");
    }).toThrow("Progress already started");
    progress.stop();
    expect(
      () => new TerminalProgress(captureOutput().stream, false, true, 0),
    ).toThrow("Max tasks must be a positive integer");
  });

  it("writes persistent event lines when non-interactive", () => {
    // Arrange
    const output = captureOutput();
    const progress = new TerminalProgress(output.stream, false);
    // Act
    progress.start(terminalGraph, "check");
    progress.update(event(terminalBuild, "running"));
    progress.update(event(terminalBuild, "succeeded", { durationMs: 10 }));
    progress.update(event(terminalCheck, "succeeded"));
    progress.stop();
    // Assert
    const text = output.text();
    expect(text).toContain("build");
    expect(text).toContain("check");
    expect(progress.summary()).toContain("Tasks: 1");
  });

  it("renders live frames when interactive", () => {
    // Arrange
    const output = captureOutput({ columns: 80, rows: 24 });
    const progress = new TerminalProgress(output.stream, true);
    // Act
    progress.start(terminalGraph, "check");
    progress.update(event(terminalBuild, "running"));
    progress.update(event(terminalBuild, "succeeded"));
    progress.update(event(terminalCheck, "succeeded"));
    progress.stop();
    // Assert: log-update output plus the persisted final frame.
    expect(output.text()).toContain("build");
    expect(output.text()).toContain("check");
  });

  it("persists a final frame through the scroll view", () => {
    // Arrange
    const output = captureOutput({ columns: 40, rows: 10 });
    const { input, setRawMode } = fakeInput();
    const progress = new TerminalProgress(output.stream, true, true, 100, {
      command: "task-runner run check",
      input,
      onInterrupt: vi.fn(),
    });
    // Act
    progress.start(terminalGraph, "check");
    progress.update(event(terminalBuild, "running"));
    progress.update(event(terminalBuild, "succeeded"));
    progress.update(event(terminalCheck, "succeeded"));
    progress.stop();
    // Assert
    expect(output.text()).toContain("task-runner run check");
    expect(setRawMode).toHaveBeenCalledWith(true);
    expect(setRawMode).toHaveBeenCalledWith(false);
  });
});
