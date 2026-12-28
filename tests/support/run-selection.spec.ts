import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConcurrencySetting, RunResult } from "#root";

import { executeGraph, runTasks } from "#root";

const runLogs = vi.hoisted(() => ({ prepareRunLogDirectory: vi.fn() }));
const host = vi.hoisted(() => ({ availableParallelism: vi.fn() }));
const failureStore = vi.hoisted(() => ({
  read: vi.fn<() => Promise<readonly string[]>>(),
  write: vi.fn(),
}));

vi.mock("../../src/application", () => ({ executeGraph: vi.fn() }));
vi.mock("../../src/infrastructure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/infrastructure")>()),
  createFailedTaskStore: vi.fn(() => ({
    read: failureStore.read,
    write: failureStore.write,
  })),
}));
vi.mock("../../src/bootstrap/run-logs", () => ({
  prepareRunLogDirectory: runLogs.prepareRunLogDirectory,
}));
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  availableParallelism: host.availableParallelism,
}));

const directories: string[] = [];

const fixture = (config: unknown): string => {
  const directory = mkdtempSync(path.join(tmpdir(), "runner-selection-"));
  directories.push(directory);
  writeFileSync(path.join(directory, "package.json"), "{}");
  writeFileSync(
    path.join(directory, "task-runner.json"),
    JSON.stringify(config),
  );
  return directory;
};

const succeeded = (): RunResult => ({
  errors: [],
  states: new Map(),
  success: true,
});

beforeEach(() => {
  runLogs.prepareRunLogDirectory.mockReturnValue(
    Promise.resolve({ directory: "unused", release: vi.fn() }),
  );
  vi.mocked(executeGraph).mockResolvedValue(succeeded());
  failureStore.read.mockResolvedValue([]);
  failureStore.write.mockResolvedValue(undefined);
  host.availableParallelism.mockReturnValue(8);
  vi.stubEnv("CI", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true });
});

describe("run task selection and failure reporting", () => {
  it("rejects entrypoints missing from the selected package", async () => {
    // Arrange
    const directory = fixture({
      packages: { ".": { check: { run: { command: "true", kind: "shell" } } } },
      version: 2,
    });

    // Act & Assert
    await expect(runTasks("missing", { cwd: directory })).rejects.toThrow(
      'Unknown task "missing" in package .',
    );
  });

  it("rejects packages absent from the configuration", async () => {
    // Arrange
    const directory = fixture({
      packages: { ".": { check: { run: { command: "true", kind: "shell" } } } },
      version: 2,
    });

    // Act & Assert
    await expect(
      runTasks("check", { cwd: directory, package: "apps/web" }),
    ).rejects.toThrow('Unknown task "check" in package apps/web');
  });

  it.each([0, 1.5])(
    "rejects invalid concurrency value %s",
    async (concurrency) => {
      // Arrange
      const directory = fixture({
        packages: { ".": { check: {} } },
        version: 2,
      });

      // Act & Assert
      await expect(
        runTasks("check", { concurrency, cwd: directory }),
      ).rejects.toThrow("Concurrency must be auto or a positive integer");
    },
  );

  it("falls back to host parallelism for unrecognized concurrency settings", async () => {
    // Arrange
    const directory = fixture({ packages: { ".": { check: {} } }, version: 2 });

    // Act
    await runTasks("check", {
      concurrency: "bogus" as unknown as ConcurrencySetting,
      cwd: directory,
    });

    // Assert
    expect(executeGraph).toHaveBeenCalledWith(
      expect.any(Map),
      expect.any(Function),
      expect.objectContaining({ concurrency: 4 }),
    );
  });

  it("retries previously failed tasks first", async () => {
    // Arrange
    const directory = fixture({
      packages: {
        ".": {
          build: { run: { command: "tsc", kind: "shell" } },
          check: {
            dependsOn: ["build"],
            run: { command: "vitest", kind: "shell" },
          },
        },
      },
      version: 2,
    });
    const cache = path.join(directory, "temp", "task-runner", "cache");
    mkdirSync(cache, { recursive: true });
    writeFileSync(
      path.join(cache, "last-failed-tasks.json"),
      JSON.stringify({
        completedAt: 1,
        failedTasks: ["check"],
        runId: "seed-run",
        version: 2,
      }),
    );
    failureStore.read.mockResolvedValue(["check"]);

    // Act
    await runTasks("check", { concurrency: 1, cwd: directory });

    // Assert
    const options = vi.mocked(executeGraph).mock.calls.at(-1)?.[2];
    expect(options?.priorityTasks).toHaveLength(1);
    expect(options?.forceRunTasks).toHaveLength(1);
  });

  it("reports record write failures without discarding the run result", async () => {
    // Arrange
    const directory = fixture({
      packages: { ".": { check: { run: { command: "true", kind: "shell" } } } },
      version: 2,
    });
    const writeError = new Error("failed-task record write rejected");
    failureStore.write.mockRejectedValue(writeError);

    // Act
    const result = await runTasks("check", { concurrency: 1, cwd: directory });

    // Assert
    expect(result.success).toBe(false);
    expect(result.errors).toEqual([writeError]);
  });

  it("rethrows execution failures when log cleanup succeeds", async () => {
    // Arrange
    const directory = fixture({ packages: { ".": { check: {} } }, version: 2 });
    const executionError = new Error("execution failed");
    vi.mocked(executeGraph).mockRejectedValue(executionError);

    // Act & Assert
    await expect(
      runTasks("check", { concurrency: 1, cwd: directory }),
    ).rejects.toBe(executionError);
  });

  it("rethrows cleanup failures when execution succeeds", async () => {
    // Arrange
    const directory = fixture({ packages: { ".": { check: {} } }, version: 2 });
    const cleanupError = new Error("log cleanup failed");
    runLogs.prepareRunLogDirectory.mockReturnValueOnce(
      Promise.resolve({
        directory: "unused",
        release: () => {
          throw cleanupError;
        },
      }),
    );

    // Act & Assert
    await expect(
      runTasks("check", { concurrency: 1, cwd: directory }),
    ).rejects.toBe(cleanupError);
  });

  it("rejects runs whose executor returns no result", async () => {
    // Arrange
    const directory = fixture({ packages: { ".": { check: {} } }, version: 2 });
    vi.mocked(executeGraph).mockResolvedValue(
      undefined as unknown as RunResult,
    );

    // Act & Assert
    await expect(
      runTasks("check", { concurrency: 1, cwd: directory }),
    ).rejects.toThrow("Execution returned no result");
  });
});
