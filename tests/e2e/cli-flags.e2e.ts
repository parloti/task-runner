import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const twoTaskConfig = {
  packages: {
    ".": {
      a: { run: { command: `node -e "process.exit(4)"`, kind: "shell" } },
      b: {
        run: {
          command: `node -e "setTimeout(()=>require('fs').writeFileSync('b','1'),300)"`,
          kind: "shell",
        },
      },
      check: { dependsOn: ["a", "b"] },
    },
  },
  version: 2,
} as const;

describe("task-runner CLI options", () => {
  it("honors --ci, --concurrency, --no-cache, and selection flags", async () => {
    // Arrange
    const directory = cliFixture({
      packages: {
        ".": {
          a: {
            run: {
              command: `node -e "require('fs').writeFileSync('a','1')"`,
              kind: "shell",
            },
          },
          b: {
            run: {
              command: `node -e "require('fs').writeFileSync('b','1')"`,
              kind: "shell",
            },
          },
          check: { dependsOn: ["a", "b"] },
        },
      },
      version: 2,
    });
    try {
      // Act: last --keep-going/--random flags win; --config is explicit.
      const result = await invokeCli(
        [
          "run",
          "check",
          "--ci",
          "--concurrency",
          "2",
          "--no-cache",
          "--collapse",
          "false",
          "--max-tasks",
          "10",
          "--no-keep-going",
          "--keep-going",
          "--no-random",
          "--random",
          "--no-scroll",
          "--config",
          "task-runner.json",
        ],
        directory,
      );
      // Assert
      expect(result.exitCode).toBe(0);
    } finally {
      cleanup(directory);
    }
  });

  it("stops scheduling independent tasks with --no-keep-going", async () => {
    // Arrange
    const directory = cliFixture(twoTaskConfig);
    try {
      vi.stubEnv("CI", "");
      // Act
      const result = await invokeCli(
        [
          "run",
          "check",
          "--concurrency",
          "1",
          "--no-keep-going",
          "--no-random",
        ],
        directory,
      );
      // Assert
      expect(result.exitCode).toBe(1);
      expect(existsSync(path.join(directory, "b"))).toBe(false);
    } finally {
      cleanup(directory);
    }
  });

  it("continues independent tasks with --keep-going after a failure", async () => {
    // Arrange
    const directory = cliFixture(twoTaskConfig);
    try {
      vi.stubEnv("CI", "");
      // Act
      const result = await invokeCli(
        ["run", "check", "--keep-going", "--no-random"],
        directory,
      );
      // Assert
      expect(result.exitCode).toBe(1);
      expect(existsSync(path.join(directory, "b"))).toBe(true);
    } finally {
      cleanup(directory);
    }
  });
});
