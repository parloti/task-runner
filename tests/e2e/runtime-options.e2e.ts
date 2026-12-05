import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { TaskEvent } from "#root";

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

describe("run options", () => {
  it("runs independent commands with adaptive concurrency", async () => {
    // Arrange
    const directory = configFixture({
      packages: {
        ".": {
          a: {
            run: {
              command: `node -e "setTimeout(()=>require('fs').writeFileSync('a','1'),120)"`,
              kind: "shell",
            },
          },
          b: {
            run: {
              command: `node -e "setTimeout(()=>require('fs').writeFileSync('b','1'),120)"`,
              kind: "shell",
            },
          },
          c: {
            run: {
              command: `node -e "setTimeout(()=>require('fs').writeFileSync('c','1'),120)"`,
              kind: "shell",
            },
          },
          check: { dependsOn: ["a", "b", "c"] },
        },
      },
      version: 2,
    });
    try {
      vi.stubEnv("CI", "");
      // Act
      const result = await runTasks("check", {
        concurrency: "auto",
        cwd: directory,
      });
      // Assert
      expect(result.success).toBe(true);
      for (const name of ["a", "b", "c"])
        expect(existsSync(path.join(directory, name))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      cleanup(directory);
    }
  });

  it("honors every declared runner default", async () => {
    // Arrange
    const directory = configFixture({
      defaults: {
        ci: true,
        collapse: false,
        concurrency: 2,
        keepGoing: false,
        maxTasks: 5,
        noCache: true,
        scroll: false,
      },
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
    });
    try {
      // Act
      const result = await runTasks("check", { cwd: directory });
      // Assert
      expect(result.success).toBe(true);
      expect(readFileSync(path.join(directory, "ran"), "utf8")).toBe("yes");
    } finally {
      cleanup(directory);
    }
  });

  it("retries recorded failures before reusing cached successes", async () => {
    // Arrange
    const directory = configFixture({
      packages: {
        ".": {
          bad: {
            cache: { inputs: ["input.txt"] },
            run: {
              command: `node -e "const fs=require('fs');fs.appendFileSync('calls-bad.log','x');process.exitCode=fs.existsSync('fix')?0:7"`,
              kind: "shell",
            },
          },
          check: { dependsOn: ["bad", "good"] },
          good: {
            cache: { inputs: ["input.txt"] },
            run: {
              command: `node -e "require('fs').appendFileSync('calls-good.log','x')"`,
              kind: "shell",
            },
          },
        },
      },
      version: 2,
    });
    writeFileSync(path.join(directory, "input.txt"), "v1");
    const calls = (name: string): number =>
      readFileSync(path.join(directory, name), "utf8").length;
    try {
      vi.stubEnv("CI", "");
      const events: TaskEvent[] = [];
      const onEvent = (event: TaskEvent): void => {
        events.push(event);
      };
      // Act: first run records the failure and caches the success.
      const first = await runTasks("check", { cwd: directory, onEvent });
      // Assert
      expect(first.success).toBe(false);
      expect(calls("calls-bad.log")).toBe(1);
      expect(calls("calls-good.log")).toBe(1);
      // Act: the recorded failure is retried while the success stays cached.
      events.length = 0;
      const second = await runTasks("check", { cwd: directory, onEvent });
      // Assert
      expect(second.success).toBe(false);
      expect(calls("calls-bad.log")).toBe(2);
      expect(calls("calls-good.log")).toBe(1);
      expect(
        events.some(
          (event) =>
            event.taskId === "bad" &&
            event.status === "pending" &&
            event.cacheReason === "retry-priority",
        ),
      ).toBe(true);
      expect(
        events.some(
          (event) => event.taskId === "good" && event.status === "cached",
        ),
      ).toBe(true);
      // Act: once fixed, the retried task succeeds and clears the record.
      writeFileSync(path.join(directory, "fix"), "yes");
      const third = await runTasks("check", { cwd: directory, onEvent });
      // Assert
      expect(third.success).toBe(true);
      expect(calls("calls-bad.log")).toBe(3);
      expect(calls("calls-good.log")).toBe(1);
    } finally {
      vi.unstubAllEnvs();
      cleanup(directory);
    }
  }, 30_000);
});
