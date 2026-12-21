import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { runTasks } from "#root";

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
 * @example `configFixture({ version: 1 })` isolates one validation scenario.
 */
function configFixture(config: unknown): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "runner-e2e-config-"));
  writeFileSync(
    path.join(directory, "task-runner.json"),
    JSON.stringify(config),
  );
  return directory;
}

describe("configuration validation", () => {
  it.each([
    [{ packages: {}, version: 1 }, "Unsupported configuration version"],
    [
      { packages: {}, unexpected: true, version: 2 },
      'Unknown property "unexpected"',
    ],
    [{ $comment: 5, packages: {}, version: 2 }, "configuration $comment"],
    [
      { defaults: { bogus: 1 }, packages: {}, version: 2 },
      'Unknown property "bogus" in defaults',
    ],
    [
      { defaults: { ci: "yes" }, packages: {}, version: 2 },
      "Expected boolean: defaults ci",
    ],
    [
      { defaults: { concurrency: 0 }, packages: {}, version: 2 },
      "Concurrency must be auto or a positive integer",
    ],
    [
      { defaults: { maxTasks: 0 }, packages: {}, version: 2 },
      "Max tasks must be a positive integer",
    ],
    [{ packages: [], version: 2 }, "Expected object: packages"],
    [{ packages: { "a:b": {} }, version: 2 }, "Invalid relative package path"],
    [
      { packages: { "../outside": {} }, version: 2 },
      "Invalid relative package path",
    ],
    [
      { packages: { ".": { check: { bogus: 1 } } }, version: 2 },
      'Unknown property "bogus" in task check',
    ],
    [
      { packages: { ".": { check: { dependsOn: "build" } } }, version: 2 },
      "Expected string array: dependencies",
    ],
    [
      { packages: { ".": { check: { dependsOn: [7] } } }, version: 2 },
      "Expected string: dependencies",
    ],
    [
      { packages: { ".": { check: { dependsOn: ["#orphan"] } } }, version: 2 },
      "Missing package in task reference",
    ],
    [
      { packages: { ".": { check: { subtasks: ["build"] } } }, version: 2 },
      'Unknown property "subtasks" in task check',
    ],
    [
      {
        packages: { ".": { build: {}, check: { dependsOn: ["build"] } } },
        version: 3,
      },
      "Task check dependsOn requires a run command",
    ],
    [
      {
        packages: {
          ".": {
            build: {},
            check: {
              run: { command: "echo hi", kind: "shell" },
              subtasks: ["build"],
            },
          },
        },
        version: 3,
      },
      "Task check subtasks requires a commandless task",
    ],
    [
      { packages: { ".": { check: { run: { kind: "bogus" } } } }, version: 2 },
      "Command kind must be npm or shell",
    ],
    [
      {
        packages: { ".": { check: { run: { command: " ", kind: "shell" } } } },
        version: 2,
      },
      "Expected non-empty string: shell command",
    ],
    [
      {
        packages: { ".": { check: { run: { kind: "npm", script: "" } } } },
        version: 2,
      },
      "Expected non-empty string: npm script",
    ],
    [
      {
        packages: {
          ".": { check: { run: { args: "x", kind: "npm", script: "s" } } },
        },
        version: 2,
      },
      "Expected string array: npm args",
    ],
    [
      {
        packages: {
          ".": {
            check: { run: { kind: "npm", optional: "yes", script: "s" } },
          },
        },
        version: 2,
      },
      "optional must be boolean",
    ],
    [
      { packages: { ".": { check: { cache: "x" } } }, version: 2 },
      "Expected object: task cache",
    ],
    [
      { packages: { ".": { check: { cache: { bogus: 1 } } } }, version: 2 },
      'Unknown property "bogus" in task cache',
    ],
    [
      { packages: { ".": { check: { cache: { inputs: [] } } } }, version: 2 },
      "Cache inputs must not be empty",
    ],
    [
      {
        packages: { ".": { check: { cache: { inputs: ["../escape.txt"] } } } },
        version: 2,
      },
      "must be root-relative",
    ],
    [
      {
        packages: {
          ".": { check: { cache: { env: "PATH", inputs: ["a.txt"] } } },
        },
        version: 2,
      },
      "Expected string array: cache env",
    ],
  ])(
    "rejects malformed configuration %# before side effects",
    async (config, message) => {
      // Arrange
      const directory = configFixture(config);
      try {
        // Act & Assert
        await expect(runTasks("check", { cwd: directory })).rejects.toThrow(
          message,
        );
        expect(existsSync(path.join(directory, "logs"))).toBe(false);
      } finally {
        cleanup(directory);
      }
    },
  );
});
