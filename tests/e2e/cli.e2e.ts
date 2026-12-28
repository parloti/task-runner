import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

interface CliResult {
  readonly errors: readonly string[];
  readonly exitCode: number | string | undefined;
  readonly logs: readonly string[];
  readonly stderr: string;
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
 * Create a temporary package with a caller-supplied task-runner configuration.
 * @param config JSON value written to `task-runner.json`.
 * @returns The fixture directory containing `package.json` and the config.
 * @example `cliFixture(config)` isolates one CLI scenario.
 */
function cliFixture(config: unknown): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "runner-e2e-cli-"));
  writeFileSync(path.join(directory, "package.json"), "{}");
  writeFileSync(
    path.join(directory, "task-runner.json"),
    JSON.stringify(config),
  );
  return directory;
}

/**
 * Execute the real CLI entrypoint in-process with controlled inputs.
 * @param args Arguments following the executable name.
 * @param directory Working directory containing the fixture configuration.
 * @returns Captured console output, progress writes, and the process exit code.
 * @example `await invokeCli(["run", "check"], directory)` runs `check` once.
 */
async function invokeCli(
  args: readonly string[],
  directory: string,
): Promise<CliResult> {
  const previousArgv = process.argv;
  const previousCwd = process.cwd();
  const previousExitCode = process.exitCode;
  const logs: string[] = [];
  const errors: string[] = [];
  const stderrChunks: string[] = [];
  const logSpy = vi
    .spyOn(console, "log")
    .mockImplementation((...values: unknown[]) => {
      logs.push(values.map(String).join(" "));
    });
  const errorSpy = vi
    .spyOn(console, "error")
    .mockImplementation((...values: unknown[]) => {
      errors.push(values.map(String).join(" "));
    });
  const writeSpy = vi
    .spyOn(process.stderr, "write")
    .mockImplementation((chunk: unknown) => {
      stderrChunks.push(String(chunk));
      return true;
    });
  process.argv = [process.argv[0] ?? "node", "task-runner", ...args];
  process.chdir(directory);
  process.exitCode = undefined;
  vi.resetModules();
  let exitCode: number | string | undefined;
  try {
    await vi.importActual("../../src/bootstrap/cli");
    exitCode = process.exitCode;
  } finally {
    process.argv = previousArgv;
    process.chdir(previousCwd);
    process.exitCode = previousExitCode;
    logSpy.mockRestore();
    errorSpy.mockRestore();
    writeSpy.mockRestore();
  }
  return { errors, exitCode, logs, stderr: stderrChunks.join("") };
}

const shellConfig = (command: string): unknown => ({
  packages: { ".": { check: { run: { command, kind: "shell" } } } },
  version: 2,
});

describe("task-runner CLI", () => {
  it("prints usage and exits successfully for --help", async () => {
    // Arrange
    const directory = cliFixture(shellConfig("unused"));
    try {
      // Act
      const result = await invokeCli(["run", "check", "--help"], directory);
      // Assert
      expect(result.exitCode).toBeUndefined();
      expect(result.logs.join("\n")).toContain("task-runner run <entrypoint>");
    } finally {
      cleanup(directory);
    }
  });

  it("prints usage and fails when the entrypoint is missing", async () => {
    // Arrange
    const directory = cliFixture(shellConfig("unused"));
    try {
      // Act
      const result = await invokeCli(["run"], directory);
      // Assert
      expect(result.exitCode).toBe(1);
      expect(result.errors.join("\n")).toContain("Usage: task-runner run");
    } finally {
      cleanup(directory);
    }
  });

  it("rejects invalid option values before running tasks", async () => {
    // Arrange
    const directory = cliFixture(shellConfig("unused"));
    try {
      // Act & Assert
      for (const [args, message] of [
        [["run", "check", "--concurrency", "abc"], "Concurrency must be"],
        [["run", "check", "--concurrency", "0"], "Concurrency must be"],
        [["run", "check", "--collapse", "maybe"], "Collapse must be"],
        [["run", "check", "--max-tasks", "x"], "Max tasks must be"],
        [["run", "check", "--bogus"], "Unknown option"],
      ] as const) {
        const result = await invokeCli(args, directory);
        expect(result.exitCode).toBe(1);
        expect(result.errors.join("\n")).toContain(message);
      }
    } finally {
      cleanup(directory);
    }
  });

  it("fails when the configuration file is missing", async () => {
    // Arrange
    const directory = mkdtempSync(
      path.join(os.tmpdir(), "runner-e2e-noconfig-"),
    );
    try {
      // Act
      const result = await invokeCli(["run", "check"], directory);
      // Assert
      expect(result.exitCode).toBe(1);
      expect(result.errors.join("\n")).toContain("task-runner.json");
    } finally {
      cleanup(directory);
    }
  });

  it("fails for an unknown task entrypoint", async () => {
    // Arrange
    const directory = cliFixture(shellConfig("unused"));
    try {
      // Act
      const result = await invokeCli(["run", "missing"], directory);
      // Assert
      expect(result.exitCode).toBe(1);
      expect(result.errors.join("\n")).toContain('Unknown task "missing"');
    } finally {
      cleanup(directory);
    }
  });

  it("runs a shell task and reports success with progress lines", async () => {
    // Arrange
    const directory = cliFixture({
      packages: {
        ".": {
          build: {
            run: {
              command: `node -e "require('fs').writeFileSync('built','yes')"`,
              kind: "shell",
            },
          },
          check: { dependsOn: ["build"] },
        },
      },
      version: 2,
    });
    try {
      vi.stubEnv("CI", "");
      // Act
      const result = await invokeCli(["run", "check"], directory);
      // Assert
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("check");
      expect(result.stderr).toContain("build");
      expect(result.errors.join("\n")).toContain("Tasks: 1");
      expect(result.errors.join("\n")).toContain("Finished at:");
    } finally {
      cleanup(directory);
    }
  });

  it("exits with code 1 and prints command failures", async () => {
    // Arrange
    const directory = cliFixture(shellConfig(`node -e "process.exit(3)"`));
    try {
      vi.stubEnv("CI", "");
      // Act
      const result = await invokeCli(["run", "check"], directory);
      // Assert
      expect(result.exitCode).toBe(1);
      expect(result.errors.join("\n")).toContain("Command failed");
    } finally {
      cleanup(directory);
    }
  });
});
