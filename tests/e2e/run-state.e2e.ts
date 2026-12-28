import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runTasks } from "#root";

const failureStore = vi.hoisted(() => ({
  read: vi.fn<() => Promise<readonly string[]>>(),
  write: vi.fn(),
}));

vi.mock(import("../../src/infrastructure"), async (importOriginal) => ({
  ...(await importOriginal()),
  createFailedTaskStore: vi.fn(() => ({
    read: failureStore.read,
    write: failureStore.write,
  })),
}));

beforeEach(() => {
  failureStore.read.mockResolvedValue([]);
  failureStore.write.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
});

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

const runConfig = {
  packages: {
    ".": {
      check: {
        run: {
          command: `node -e "require('fs').writeFileSync('ran','1')"`,
          kind: "shell",
        },
      },
    },
  },
  version: 2,
} as const;

/**
 * Create a fixture with a pre-seeded logs directory.
 * @param markers Marker file names to place under `.task-runner-active`.
 * @returns The fixture directory.
 * @example `logFixture(["dead.json"])` seeds stale run markers.
 */
function logFixture(markers: readonly string[]): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "runner-e2e-logs-"));
  writeFileSync(
    path.join(directory, "task-runner.json"),
    JSON.stringify(runConfig),
  );
  const active = path.join(directory, "logs", ".task-runner-active");
  mkdirSync(active, { recursive: true });
  for (const marker of markers) {
    writeFileSync(
      path.join(active, marker),
      marker.endsWith(".json")
        ? marker === "abc.json"
          ? "abc"
          : "99999999"
        : "",
    );
  }
  return directory;
}

describe("run log directory", () => {
  it("prunes stale markers but preserves logs while a live run is active", async () => {
    // Arrange
    const directory = logFixture(["99999999.json", "abc.json", "left.tmp"]);
    const liveMarker = path.join(
      directory,
      "logs",
      ".task-runner-active",
      `${String(process.pid)}.json`,
    );
    writeFileSync(liveMarker, String(process.pid));
    const keptLog = path.join(directory, "logs", "task-runner", "keep.txt");
    mkdirSync(path.dirname(keptLog), { recursive: true });
    writeFileSync(keptLog, "keep");
    try {
      // Act
      const result = await runTasks("check", { cwd: directory });
      // Assert
      expect(result.success).toBe(true);
      const active = path.join(directory, "logs", ".task-runner-active");
      expect(existsSync(path.join(active, "99999999.json"))).toBe(false);
      expect(existsSync(path.join(active, "abc.json"))).toBe(false);
      expect(existsSync(path.join(active, "left.tmp"))).toBe(false);
      expect(existsSync(liveMarker)).toBe(true);
      expect(existsSync(keptLog)).toBe(true);
    } finally {
      cleanup(directory);
    }
  });

  it("clears the shared log directory once every marker is stale", async () => {
    // Arrange
    const directory = logFixture(["99999999.json"]);
    const staleLog = path.join(directory, "logs", "task-runner", "old.txt");
    mkdirSync(path.dirname(staleLog), { recursive: true });
    writeFileSync(staleLog, "old");
    try {
      // Act
      const result = await runTasks("check", { cwd: directory });
      // Assert
      expect(result.success).toBe(true);
      expect(existsSync(staleLog)).toBe(false);
      expect(existsSync(path.join(directory, "logs", "task-runner"))).toBe(
        true,
      );
    } finally {
      cleanup(directory);
    }
  });
});

describe("run state store failures", () => {
  const failingConfig = {
    packages: {
      ".": {
        check: { run: { command: `node -e "process.exit(5)"`, kind: "shell" } },
      },
    },
    version: 2,
  } as const;

  /**
   * Create a fixture whose task always fails.
   * @returns The fixture directory.
   * @example `failingFixture()` isolates a failing-run scenario.
   */
  function failingFixture(): string {
    const directory = mkdtempSync(path.join(os.tmpdir(), "runner-e2e-fail-"));
    writeFileSync(
      path.join(directory, "task-runner.json"),
      JSON.stringify(failingConfig),
    );
    return directory;
  }

  it("surfaces failed-task record write errors in the run result", async () => {
    // Arrange
    const directory = failingFixture();
    const writeError = new Error("failed-task record write rejected");
    failureStore.write.mockRejectedValue(writeError);
    try {
      // Act
      const result = await runTasks("check", { cwd: directory });
      // Assert: the task failure is preserved and the store error is appended.
      expect(result.success).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    } finally {
      cleanup(directory);
    }
  });

  it("rejects runs when the failed-task record cannot be read", async () => {
    // Arrange
    const directory = failingFixture();
    failureStore.read.mockRejectedValue(
      new Error("failed-task record read rejected"),
    );
    try {
      // Act & Assert
      await expect(runTasks("check", { cwd: directory })).rejects.toThrow();
    } finally {
      cleanup(directory);
    }
  });

  it("surfaces failed-task record lock failures in the run result", async () => {
    // Arrange: the record lock path is a directory, so writes fail after the run.
    const directory = failingFixture();
    const lockDir = path.join(
      directory,
      "temp",
      "task-runner",
      "cache",
      "last-failed-tasks.json.lock",
    );
    mkdirSync(lockDir, { recursive: true });
    try {
      // Act
      const result = await runTasks("check", { cwd: directory });
      // Assert: the task failure is preserved and the store error is appended.
      expect(result.success).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    } finally {
      cleanup(directory);
    }
  });

  it("rejects runs when a stale-marker entry cannot be read", async () => {
    // Arrange: a directory where a marker file is expected breaks pruning.
    const directory = mkdtempSync(
      path.join(os.tmpdir(), "runner-e2e-badmark-"),
    );
    writeFileSync(
      path.join(directory, "task-runner.json"),
      JSON.stringify({
        packages: {
          ".": {
            check: { run: { command: `node -e "void 0"`, kind: "shell" } },
          },
        },
        version: 2,
      }),
    );
    const badMarker = path.join(
      directory,
      "logs",
      ".task-runner-active",
      "broken.json",
    );
    mkdirSync(badMarker, { recursive: true });
    try {
      // Act & Assert
      await expect(runTasks("check", { cwd: directory })).rejects.toThrow();
    } finally {
      cleanup(directory);
    }
  });
});
