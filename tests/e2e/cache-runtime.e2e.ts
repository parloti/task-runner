import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { RunnerConfig, TaskEvent, TaskId } from "#root";

import { runTasks } from "#root";

/**
 * Create a temporary package fixture with cached shell tasks.
 * @returns The fixture path.
 * @example `cacheFixture()` isolates one persistent-cache scenario.
 */
function cacheFixture(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "runner-e2e-cache-"));
  writeFileSync(path.join(directory, "input.txt"), "v1");
  const config: RunnerConfig = {
    packages: {
      ".": {
        check: { dependsOn: ["empty", "step"] },
        empty: {
          cache: { inputs: ["missing-*.txt"] },
          run: {
            command: `node -e "require('fs').appendFileSync('calls-empty.log','x')"`,
            kind: "shell",
          },
        },
        step: {
          cache: {
            env: ["FIXTURE_CACHE_ENV"],
            inputs: ["input.txt"],
            outputs: ["out.txt"],
          },
          run: {
            command: `node -e "const fs=require('fs');fs.appendFileSync('calls-step.log','x');fs.writeFileSync('out.txt','built')"`,
            kind: "shell",
          },
        },
      },
    },
    version: 2,
  };
  writeFileSync(
    path.join(directory, "task-runner.json"),
    JSON.stringify(config),
  );
  return directory;
}

/**
 * Count marker characters appended by a fixture command.
 * @param directory Fixture directory containing the marker file.
 * @param name Marker file name.
 * @returns Number of command invocations recorded.
 * @example `callCount(directory, "calls-step.log")` counts step runs.
 */
function callCount(directory: string, name: string): number {
  const file = path.join(directory, name);
  return existsSync(file) ? readFileSync(file, "utf8").length : 0;
}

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
 * Create a fixture whose commandless group caches a whole task subtree.
 * @returns The fixture path.
 * @example `groupCacheFixture()` isolates group-scoped cache scenarios.
 */
function groupCacheFixture(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "runner-e2e-group-"));
  writeFileSync(path.join(directory, "input.txt"), "v1");
  const config: RunnerConfig = {
    packages: {
      ".": {
        build: {
          dependsOn: ["compile"],
          run: {
            command: `node -e "const fs=require('fs');fs.appendFileSync('calls-build.log','x');fs.writeFileSync('out.txt','built')"`,
            kind: "shell",
          },
        },
        check: { dependsOn: ["pipeline"] },
        compile: {
          run: {
            command: `node -e "require('fs').appendFileSync('calls-compile.log','x')"`,
            kind: "shell",
          },
        },
        pipeline: {
          cache: { inputs: ["input.txt"], outputs: ["out.txt"] },
          dependsOn: ["build", "compile"],
        },
      },
    },
    version: 2,
  };
  writeFileSync(
    path.join(directory, "task-runner.json"),
    JSON.stringify(config),
  );
  return directory;
}

describe("persistent task cache", () => {
  it("caches a whole commandless group until declared outputs disappear", async () => {
    // Arrange
    const directory = groupCacheFixture();
    const events: TaskEvent[] = [];
    const onEvent = (event: TaskEvent): void => {
      events.push(event);
    };
    try {
      vi.stubEnv("CI", "");
      // Act: first run executes the whole subtree and records the group.
      const first = await runTasks("check", { cwd: directory, onEvent });
      // Assert
      expect(first.success).toBe(true);
      expect(callCount(directory, "calls-compile.log")).toBe(1);
      expect(callCount(directory, "calls-build.log")).toBe(1);
      // Act: the group record covers every member without re-executing.
      events.length = 0;
      const second = await runTasks("check", { cwd: directory, onEvent });
      // Assert
      expect(second.success).toBe(true);
      expect(callCount(directory, "calls-compile.log")).toBe(1);
      expect(callCount(directory, "calls-build.log")).toBe(1);
      expect(
        events.filter((event) => event.status === "cached").length,
      ).toBeGreaterThan(0);
      // Act: removing a declared output invalidates the group record.
      rmSync(path.join(directory, "out.txt"));
      events.length = 0;
      const third = await runTasks("check", { cwd: directory, onEvent });
      // Assert
      expect(third.success).toBe(true);
      expect(callCount(directory, "calls-compile.log")).toBe(2);
      expect(callCount(directory, "calls-build.log")).toBe(2);
      expect(
        events.some(
          (event) =>
            event.taskId === "pipeline" &&
            event.status === "pending" &&
            event.cacheReason === "outputs-missing",
        ),
      ).toBe(true);
      // Act: rebuilt outputs make the refreshed record reusable again.
      const fourth = await runTasks("check", { cwd: directory, onEvent });
      // Assert
      expect(fourth.success).toBe(true);
      expect(callCount(directory, "calls-build.log")).toBe(2);
    } finally {
      vi.unstubAllEnvs();
      cleanup(directory);
    }
  }, 30_000);

  it("surfaces cache reasons, empty inputs, and environment changes through runTasks", async () => {
    // Arrange
    const directory = cacheFixture();
    const events: TaskEvent[] = [];
    const onEvent = (event: TaskEvent): void => {
      events.push(event);
    };
    try {
      vi.stubEnv("CI", "");
      // Act: first run executes both commands.
      const first = await runTasks("check", { cwd: directory, onEvent });
      // Assert
      expect(first.success).toBe(true);
      expect(callCount(directory, "calls-step.log")).toBe(1);
      expect(callCount(directory, "calls-empty.log")).toBe(1);
      expect(
        events.some(
          (event) =>
            event.taskId === "empty" &&
            event.status === "pending" &&
            event.cacheReason === "no-input-files",
        ),
      ).toBe(true);
      expect(
        events.some(
          (event) =>
            event.taskId === "empty" &&
            event.status === "succeeded" &&
            event.cacheReason === "no-input-files",
        ),
      ).toBe(true);
      // Act: second run reuses the recorded step result only.
      events.length = 0;
      const second = await runTasks("check", { cwd: directory, onEvent });
      // Assert
      expect(second.success).toBe(true);
      expect(second.states.get("step" as TaskId)).toBe("cached");
      expect(
        events.some(
          (event) => event.taskId === "step" && event.status === "cached",
        ),
      ).toBe(true);
      expect(callCount(directory, "calls-step.log")).toBe(1);
      expect(callCount(directory, "calls-empty.log")).toBe(2);
      // Act: a declared environment change invalidates the fingerprint.
      vi.stubEnv("FIXTURE_CACHE_ENV", "changed");
      const third = await runTasks("check", { cwd: directory, onEvent });
      // Assert
      expect(third.success).toBe(true);
      expect(callCount(directory, "calls-step.log")).toBe(2);
      // Act: corrupted records are rejected instead of treated as misses.
      const cacheDirectory = path.join(
        directory,
        "temp",
        "task-runner",
        "cache",
      );
      const recordName = readdirSync(cacheDirectory).find(
        (name) => name.endsWith(".json") && !name.startsWith("last-failed"),
      );
      if (recordName === undefined) throw new Error("Expected a cache record");
      const record = JSON.parse(
        readFileSync(path.join(cacheDirectory, recordName), "utf8"),
      ) as { version: number };
      expect(record.version).toBe(1);
      writeFileSync(path.join(cacheDirectory, recordName), "{}");
      await expect(
        runTasks("check", { cwd: directory, onEvent }),
      ).rejects.toThrow("Invalid task cache record");
    } finally {
      vi.unstubAllEnvs();
      cleanup(directory);
    }
  }, 30_000);
});
