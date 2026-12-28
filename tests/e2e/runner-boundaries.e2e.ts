import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { CommandFailedError, runTasks, TaskCancelledError } from "#root";

const { serializeEventError } = await vi.importActual<
  typeof import("../../src/bootstrap/event-error")
>("../../src/bootstrap/event-error");
const { printError } = await vi.importActual<
  typeof import("../../src/bootstrap/cli-errors")
>("../../src/bootstrap/cli-errors");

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
 * @example `configFixture(config)` isolates one validation scenario.
 */
function configFixture(config: unknown): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "runner-e2e-bound-"));
  writeFileSync(
    path.join(directory, "task-runner.json"),
    JSON.stringify(config),
  );
  return directory;
}

describe("runner boundary failures", () => {
  it("fails npm tasks when npm-cli.js cannot be located", async () => {
    // Arrange
    const directory = configFixture({
      packages: { ".": { check: { run: { kind: "npm", script: "check" } } } },
      version: 2,
    });
    writeFileSync(
      path.join(directory, "package.json"),
      JSON.stringify({ scripts: { check: "echo hi" } }),
    );
    const missingNode = path.join(directory, "missing", "node.exe");
    const missingNpmCli = path.join(directory, "missing", "npm-cli.js");
    vi.stubEnv("npm_execpath", missingNpmCli);
    vi.stubEnv("PATH", "");
    const execPath = Object.getOwnPropertyDescriptor(process, "execPath");
    Object.defineProperty(process, "execPath", {
      configurable: true,
      value: missingNode,
    });
    try {
      // Act
      const result = await runTasks("check", { cwd: directory });
      // Assert
      expect(result.success).toBe(false);
      const messages = result.errors
        .map((error) =>
          error instanceof Error
            ? `${error.name}: ${error.message}`
            : String(error),
        )
        .join("\n");
      expect(messages).toContain("npm-cli.js");
    } finally {
      if (execPath !== undefined)
        Object.defineProperty(process, "execPath", execPath);
      vi.unstubAllEnvs();
      cleanup(directory);
    }
  });

  it("rejects corrupt cache records with a rerun hint", async () => {
    // Arrange
    vi.stubEnv("CI", "");
    const directory = configFixture({
      packages: {
        ".": {
          check: {
            cache: { inputs: ["input.txt"], outputs: ["output.txt"] },
            run: {
              command: `node -e "require('fs').writeFileSync('output.txt','v')"`,
              kind: "shell",
            },
          },
        },
      },
      version: 2,
    });
    writeFileSync(path.join(directory, "input.txt"), "v1");
    try {
      const first = await runTasks("check", { cwd: directory });
      expect(first.success).toBe(true);
      // Act: corrupt the persisted record, then rerun.
      const cacheDir = path.join(directory, "temp", "task-runner", "cache");
      const records = readdirSync(cacheDir).filter((name) =>
        name.endsWith(".json"),
      );
      expect(records.length).toBeGreaterThan(0);
      const record = records[0];
      if (record === undefined) throw new Error("missing cache record");
      writeFileSync(path.join(cacheDir, record), "not-json");
      // Assert
      await expect(runTasks("check", { cwd: directory })).rejects.toThrow(
        "Invalid task cache record",
      );
    } finally {
      vi.unstubAllEnvs();
      cleanup(directory);
    }
  });
});

describe("event error serialization", () => {
  it("bounds depth, aggregate size, and non-error values", () => {
    // Arrange
    let deep: Error = new Error("bottom");
    for (let index = 0; index < 40; index++)
      deep = new Error(`level-${String(index)}`, { cause: deep });
    const wide = new AggregateError(
      Array.from({ length: 12 }, (_, index) => new Error(`e${String(index)}`)),
      "wide",
    );
    const massive = new AggregateError(
      Array.from(
        { length: 10 },
        () =>
          new AggregateError(
            Array.from({ length: 10 }, () => new Error("nested")),
            "inner",
          ),
      ),
      "massive",
    );
    const coded = Object.assign(new Error("coded"), { code: "E_CUSTOM" });
    // Act & Assert
    const deepResult = serializeEventError(deep);
    expect(JSON.stringify(deepResult)).toContain('"truncated":true');
    expect(JSON.stringify(serializeEventError(massive))).toContain(
      "TruncatedError",
    );
    const wideResult = serializeEventError(wide);
    expect(wideResult.truncated).toBe(true);
    expect(wideResult.errors).toHaveLength(10);
    expect(serializeEventError("text")).toMatchObject({
      message: "text",
      name: "NonError",
    });
    expect(serializeEventError(coded)).toMatchObject({ code: "E_CUSTOM" });
    expect(serializeEventError(42)).toMatchObject({ name: "NonError" });
  });
});

describe("CLI error printing", () => {
  it("flattens aggregates and prints each failure once", () => {
    // Arrange
    const lines: string[] = [];
    const spy = vi
      .spyOn(console, "error")
      .mockImplementation((...values: unknown[]) => {
        lines.push(values.map(String).join(" "));
      });
    try {
      // Act
      printError(
        new AggregateError(
          [
            new CommandFailedError("build", 1, "/logs/build.log"),
            new TaskCancelledError("lint"),
            new Error("plain"),
            "raw-value",
          ],
          "batch",
        ),
      );
      // Assert
      const output = lines.join("\n");
      expect(output).toContain("Command failed (1): build");
      expect(output).toContain("Cancelled task: lint");
      expect(output).toContain("plain");
      expect(output).toContain("raw-value");
      expect(output).not.toContain("batch");
    } finally {
      spy.mockRestore();
    }
  });
});
