import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { RunnerConfig } from "#root";

import { createWorkspacePreset, runTasks } from "#root";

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
 * @example `configFixture({ version: 2 })` isolates one discovery scenario.
 */
function configFixture(config: unknown): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "runner-e2e-config-"));
  writeFileSync(
    path.join(directory, "task-runner.json"),
    JSON.stringify(config),
  );
  return directory;
}

describe("workspace discovery", () => {
  it("resolves the configuration upward and rejects directories outside the root", async () => {
    // Arrange
    const runnable = {
      packages: {
        ".": {
          check: {
            run: {
              command: `node -e "require('fs').writeFileSync('ran','yes')"`,
              kind: "shell",
            },
          },
        },
      },
      version: 2,
    };
    const directory = configFixture(runnable);
    const nested = path.join(directory, "nested", "deeper");
    mkdirSync(nested, { recursive: true });
    const outsider = mkdtempSync(path.join(os.tmpdir(), "runner-e2e-out-"));
    try {
      // Act & Assert: upward discovery and most-specific package selection.
      const result = await runTasks("check", { cwd: nested });
      expect(result.success).toBe(true);
      // A working directory outside the configuration root is rejected.
      await expect(
        runTasks("check", {
          config: path.join(directory, "task-runner.json"),
          cwd: outsider,
        }),
      ).rejects.toThrow("outside the configuration root");
      // A root without a matching package entry is rejected.
      const scoped = configFixture({
        packages: { app: { check: {} } },
        version: 2,
      });
      try {
        await expect(runTasks("check", { cwd: scoped })).rejects.toThrow(
          "no configured package",
        );
      } finally {
        cleanup(scoped);
      }
      // Missing configurations are reported after upward discovery fails.
      const empty = mkdtempSync(path.join(os.tmpdir(), "runner-e2e-none-"));
      try {
        await expect(runTasks("check", { cwd: empty })).rejects.toThrow(
          "No task-runner.json found",
        );
      } finally {
        cleanup(empty);
      }
    } finally {
      cleanup(directory);
      cleanup(outsider);
    }
  });

  it("formats caller-defined workspace tasks as a version-2 preset", () => {
    // Act
    const preset = createWorkspacePreset({
      defaults: { concurrency: 2 },
      packages: {
        ".": {
          build: { run: { command: "build", kind: "shell" } },
          check: { dependsOn: [], run: { kind: "npm", script: "check" } },
          validate: { cache: { inputs: ["src/**"] }, dependsOn: ["build"] },
        },
        app: { test: { run: { kind: "npm", script: "test" } } },
      },
    });
    // Assert
    expect(preset).toEqual({
      defaults: { concurrency: 2 },
      packages: {
        ".": {
          build: { run: { command: "build", kind: "shell" } },
          check: { run: { kind: "npm", script: "check" } },
          validate: { cache: { inputs: ["src/**"] }, dependsOn: ["build"] },
        },
        app: { test: { run: { kind: "npm", script: "test" } } },
      },
      version: 2,
    } satisfies RunnerConfig);
  });
});
