import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { executeGraph } from "../application";
import { createAutoConcurrencyController } from "../infrastructure";
import { runTasks } from "./run";
import { prepareRunLogDirectory } from "./run-logs";

vi.mock("../application", () => ({ executeGraph: vi.fn() }));
vi.mock("../infrastructure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../infrastructure")>()),
  createAutoConcurrencyController: vi.fn(),
}));
vi.mock("./run-logs", () => ({ prepareRunLogDirectory: vi.fn() }));
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  availableParallelism: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

beforeEach(() => {
  vi.mocked(createAutoConcurrencyController).mockImplementation(() => {
    const maxConcurrency = vi.mocked(availableParallelism)();
    return {
      close: vi.fn(),
      currentConcurrency: 1,
      maxConcurrency,
      revision: 0,
      waitForChange: (_revision, signal) =>
        new Promise<void>((resolve) => {
          signal?.addEventListener(
            "abort",
            () => {
              resolve();
            },
            { once: true },
          );
        }),
    };
  });
  vi.mocked(prepareRunLogDirectory).mockImplementation((root) =>
    Promise.resolve({
      directory: path.join(root, "logs", "task-runner"),
      release: vi.fn(),
    }),
  );
});

describe("runtime concurrency policy", () => {
  it.each([
    { ci: false, cpus: 8, expected: 8, requested: undefined },
    { ci: false, cpus: 5, expected: 5, requested: undefined },
    { ci: false, cpus: 1, expected: 1, requested: undefined },
    { ci: true, cpus: 8, expected: 1, requested: undefined },
    { ci: false, cpus: 8, expected: 3, requested: 3 },
    { ci: true, cpus: 8, expected: 3, requested: 3 },
  ])(
    "uses $expected slots for CPUs=$cpus, CI=$ci, explicit=$requested",
    async ({ ci, cpus, expected, requested }) => {
      // Arrange
      const directory = mkdtempSync(path.join(tmpdir(), "runner-concurrency-"));
      writeFileSync(path.join(directory, "package.json"), "{}");
      writeFileSync(
        path.join(directory, "task-runner.json"),
        JSON.stringify({
          packages: { ".": { check: { dependsOn: ["end"] }, end: {} } },
          version: 2,
        }),
      );
      vi.stubEnv("CI", "");
      vi.mocked(availableParallelism).mockReturnValue(cpus);
      vi.mocked(executeGraph).mockResolvedValue({
        errors: [],
        states: new Map(),
        success: true,
      });
      try {
        // Act
        await runTasks("check", {
          ci,
          cwd: directory,
          ...(requested !== undefined && { concurrency: requested }),
        });
        // Assert
        expect(executeGraph).toHaveBeenCalledWith(
          expect.any(Map),
          expect.any(Function),
          expect.objectContaining({ concurrency: expected }),
        );
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    },
  );

  it("uses configured runtime defaults and lets explicit run options win", async () => {
    // Arrange
    const directory = mkdtempSync(path.join(tmpdir(), "runner-defaults-"));
    writeFileSync(path.join(directory, "package.json"), "{}");
    const configPath = path.join(directory, "task-runner.json");
    const packages = { ".": { check: { dependsOn: ["end"] }, end: {} } };
    vi.stubEnv("CI", "");
    vi.mocked(availableParallelism).mockReturnValue(8);
    vi.mocked(executeGraph).mockResolvedValue({
      errors: [],
      states: new Map(),
      success: true,
    });
    const scenarios = [
      {
        defaults: { concurrency: 2, random: false },
        expected: 4,
        expectedKeepGoing: true,
        expectedRandom: false,
        options: { concurrency: 4 },
      },
      {
        defaults: { ci: true, keepGoing: true },
        expected: 1,
        expectedKeepGoing: false,
        expectedRandom: true,
        options: {},
      },
      {
        defaults: { ci: true, keepGoing: true, random: false },
        expected: 8,
        expectedKeepGoing: false,
        expectedRandom: true,
        options: { ci: false, keepGoing: false, random: true },
      },
      {
        defaults: { ci: true, concurrency: 2, keepGoing: false },
        expected: 2,
        expectedKeepGoing: true,
        expectedRandom: true,
        options: { keepGoing: true },
      },
    ];
    try {
      // Act
      for (const { defaults, options } of scenarios) {
        writeFileSync(
          configPath,
          JSON.stringify({ defaults, packages, version: 2 }),
        );
        await runTasks("check", { cwd: directory, ...options });
      }

      // Assert
      expect(
        vi.mocked(executeGraph).mock.calls.map((call) => call[2].concurrency),
      ).toEqual(scenarios.map(({ expected }) => expected));
      expect(
        vi.mocked(executeGraph).mock.calls.map((call) => call[2].keepGoing),
      ).toEqual(scenarios.map(({ expectedKeepGoing }) => expectedKeepGoing));
      expect(
        vi.mocked(executeGraph).mock.calls.map((call) => call[2].random),
      ).toEqual(scenarios.map(({ expectedRandom }) => expectedRandom));
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("preserves execution and log cleanup failures together", async () => {
    // Arrange
    const directory = mkdtempSync(path.join(tmpdir(), "runner-failure-"));
    writeFileSync(path.join(directory, "package.json"), "{}");
    writeFileSync(
      path.join(directory, "task-runner.json"),
      JSON.stringify({ packages: { ".": { check: {} } }, version: 2 }),
    );
    const executionError = new Error("execution failed");
    const cleanupError = new Error("log cleanup failed");
    vi.mocked(availableParallelism).mockReturnValue(2);
    vi.mocked(executeGraph).mockRejectedValueOnce(executionError);
    vi.mocked(prepareRunLogDirectory).mockImplementationOnce((root) =>
      Promise.resolve({
        directory: path.join(root, "logs", "task-runner"),
        release: () => {
          throw cleanupError;
        },
      }),
    );

    try {
      // Act
      let failure: unknown;
      try {
        await runTasks("check", { cwd: directory });
      } catch (error) {
        failure = error;
      }

      // Assert
      expect(failure).toBeInstanceOf(AggregateError);
      if (!(failure instanceof AggregateError))
        throw new Error("Expected combined execution and cleanup errors");
      expect(failure.errors).toEqual([executionError, cleanupError]);
      expect(failure.cause).toBe(cleanupError);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});
