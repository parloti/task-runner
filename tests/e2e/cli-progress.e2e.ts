import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

interface CliResult {
  readonly errors: readonly string[];
  readonly exitCode: number | string | undefined;
  readonly logs: readonly string[];
  readonly stderr: string;
}

interface StubbedProperty {
  readonly descriptor: PropertyDescriptor | undefined;
  readonly name: string;
  readonly stream: object;
}

const stubbedProperties: StubbedProperty[] = [];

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

/**
 * Restore every stream property stubbed through `stubStreamProperty`.
 * @example `afterEach(restoreStubs)` in the CLI progress scenario file.
 */
function restoreStubs(): void {
  for (const { descriptor, name, stream } of stubbedProperties.splice(0)) {
    if (descriptor === undefined) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete (stream as Record<string, unknown>)[name];
    } else {
      Object.defineProperty(stream, name, descriptor);
    }
  }
}

/**
 * Override an `isTTY`-style stream property until `restoreStubs` runs.
 * @param stream Process stream to modify.
 * @param name Property name to define.
 * @param value Replacement value.
 * @example `stubStreamProperty(process.stderr, "isTTY", true)` simulates a TTY.
 */
function stubStreamProperty(
  stream: object,
  name: string,
  value: unknown,
): void {
  stubbedProperties.push({
    descriptor: Object.getOwnPropertyDescriptor(stream, name),
    name,
    stream,
  });
  Object.defineProperty(stream, name, { configurable: true, value });
}

afterEach(() => {
  restoreStubs();
  vi.unstubAllEnvs();
});

const slowConfig = {
  packages: {
    ".": {
      check: { dependsOn: ["slow"] },
      slow: {
        run: { command: `node -e "setTimeout(()=>{},10000)"`, kind: "shell" },
      },
    },
  },
  version: 2,
} as const;

describe("task-runner CLI progress", () => {
  it("renders interactive progress when stderr is a TTY", async () => {
    // Arrange
    const directory = cliFixture({
      packages: {
        ".": {
          check: { dependsOn: ["slow"] },
          slow: {
            run: { command: `node -e "setTimeout(()=>{},300)"`, kind: "shell" },
          },
        },
      },
      version: 2,
    });
    stubStreamProperty(process.stderr, "isTTY", true);
    try {
      vi.stubEnv("CI", "");
      vi.stubEnv("TERM", "xterm-256color");
      // Act
      const result = await invokeCli(["run", "check"], directory);
      // Assert
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("check");
      expect(result.errors.join("\n")).toContain("Tasks: 1");
    } finally {
      cleanup(directory);
    }
  });

  it("exits with the signal code when SIGINT interrupts a run", async () => {
    // Arrange
    const directory = cliFixture(slowConfig);
    vi.stubEnv("CI", "");
    const interrupt = setTimeout(() => {
      process.emit("SIGINT");
    }, 200);
    try {
      // Act
      const result = await invokeCli(["run", "check"], directory);
      // Assert
      expect(result.exitCode).toBe(130);
    } finally {
      clearTimeout(interrupt);
      cleanup(directory);
    }
  }, 30_000);
});
