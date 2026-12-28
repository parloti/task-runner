import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { make } from "ts-brand";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CompiledTask, ExecuteCommand, TaskId } from "#root";

interface ProcessModule {
  createProcessExecutor: (
    root: string,
    runDirectory: string,
    ci: boolean,
    packagePaths?: readonly string[],
  ) => ExecuteCommand;
}

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  existsSync: vi.fn(() => false),
}));

const { createProcessExecutor } = await vi.importActual<ProcessModule>(
  "../../src/infrastructure/process",
);

const directories: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true });
});

const npmTask = (): CompiledTask => ({
  dependsOn: [],
  id: make<TaskId>()("npm-check"),
  package: ".",
  run: { kind: "npm", script: "check" },
});

describe("npm CLI discovery", () => {
  it("reports when no npm CLI script can be located", async () => {
    // Arrange
    const directory = mkdtempSync(
      path.join(os.tmpdir(), "runner-npm-missing-"),
    );
    directories.push(directory);
    const executor = createProcessExecutor(directory, directory, false);

    // Act & Assert
    await expect(
      executor(npmTask(), new AbortController().signal),
    ).rejects.toThrow("Cannot locate npm-cli.js");
  });

  it("reports when the PATH environment is unavailable", async () => {
    // Arrange
    const directory = mkdtempSync(path.join(os.tmpdir(), "runner-npm-nopath-"));
    directories.push(directory);
    const executor = createProcessExecutor(directory, directory, false);
    const pathEntries = Object.entries(process.env).filter(
      ([key]) => key.toLowerCase() === "path",
    );
    for (const [key] of pathEntries) Reflect.deleteProperty(process.env, key);

    // Act & Assert
    try {
      await expect(
        executor(npmTask(), new AbortController().signal),
      ).rejects.toThrow("Cannot locate npm-cli.js");
    } finally {
      for (const [key, value] of pathEntries)
        if (value !== undefined) process.env[key] = value;
    }
  });
});
