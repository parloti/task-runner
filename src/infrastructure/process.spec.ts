import { ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { make } from "ts-brand";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CommandDiagnostics, CompiledTask, TaskId } from "../domain";

import { mockSpawn, registerProcessTerminationTests } from "./__tests__";
import { createProcessExecutor } from "./process";

const task: CompiledTask = {
  dependsOn: [],
  id: make<TaskId>()("command"),
  package: ".",
  run: { command: `node -e "setTimeout(()=>{},30)"`, kind: "shell" },
};
vi.mock(import("node:child_process"), async (importOriginal) => {
  const actual = { ...(await importOriginal()) };
  return { ...actual, spawn: vi.fn() };
});
beforeEach(() => {
  vi.mocked(spawn).mockImplementation((file, args, options) =>
    mockSpawn(file, args, options),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(spawn).mockReset();
});

describe("process boundary", () => {
  it.each(["exit", "signal"] as const)(
    "does not signal a PID after observing child termination by %s",
    async (mode) => {
      const directory = mkdtempSync(path.join(os.tmpdir(), "runner-process-"));
      const child = new ChildProcess();
      Object.defineProperty(child, "pid", { value: 12_345 });
      if (mode === "exit") {
        Object.defineProperty(child, "exitCode", { value: 2 });
      } else {
        Object.defineProperty(child, "signalCode", { value: "SIGTERM" });
      }
      vi.mocked(spawn)
        .mockImplementation(() => {
          throw new Error("Unexpected termination spawn");
        })
        .mockReturnValueOnce(child);
      const executor = createProcessExecutor(directory, directory, false);
      queueMicrotask(() =>
        child.emit("close", child.exitCode, child.signalCode),
      );
      try {
        // Act & Assert
        await expect(
          executor(task, new AbortController().signal),
        ).rejects.toThrow("Command failed");
        expect(spawn).toHaveBeenCalledTimes(1);
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    },
  );
  it("does not leak a log stream when spawning throws synchronously", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "runner-process-"));
    vi.mocked(spawn).mockImplementationOnce(() => {
      throw new Error("spawn setup failed");
    });
    const executor = createProcessExecutor(directory, directory, false);
    try {
      // Act & Assert
      await expect(
        executor(task, new AbortController().signal),
      ).rejects.toThrow("spawn setup failed");
      expect(readdirSync(directory)).toEqual([]);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
  it("runs npm commands through the discovered npm CLI script", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "runner-npm-cli-"));
    const child = new ChildProcess();
    const npmTask: CompiledTask = {
      ...task,
      run: { kind: "npm", script: "check" },
    };
    vi.mocked(spawn).mockReturnValueOnce(child);
    const executor = createProcessExecutor(directory, directory, false);
    queueMicrotask(() => child.emit("close", 0));
    const argsTask: CompiledTask = {
      ...npmTask,
      run: { args: ["--watch"], kind: "npm", optional: true, script: "check" },
    };
    try {
      await executor(npmTask, new AbortController().signal);
      await executor(argsTask, new AbortController().signal);
      // Assert
      expect(spawn).toHaveBeenNthCalledWith(
        1,
        process.execPath,
        expect.arrayContaining([
          expect.stringMatching(/npm-cli\.js$/),
          "run",
          "check",
        ]),
        expect.any(Object),
      );
      expect(spawn).toHaveBeenNthCalledWith(
        2,
        process.execPath,
        expect.arrayContaining([
          expect.stringMatching(/npm-cli\.js$/),
          "run",
          "check",
          "--if-present",
          "--",
          "--watch",
        ]),
        expect.any(Object),
      );
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("does not spawn after cancellation and rejects tasks without commands", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "runner-process-"));
    const executor = createProcessExecutor(directory, directory, false);
    const controller = new AbortController();
    controller.abort(new Error("stop"));
    try {
      // Act & Assert
      await expect(executor(task, controller.signal)).rejects.toThrow(
        "Cancelled task",
      );
      const empty: CompiledTask = { dependsOn: [], id: task.id, package: "." };
      await expect(
        executor(empty, new AbortController().signal),
      ).rejects.toThrow("Missing command");
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("uses the short package label in process failures", async () => {
    // Arrange
    const packagePaths = [".", "apps/automation"];
    const label = "automation:mutation";
    const directory = mkdtempSync(path.join(os.tmpdir(), "runner-process-"));
    const executor = createProcessExecutor(
      directory,
      directory,
      true,
      packagePaths,
    );
    const mutation: CompiledTask = {
      ...task,
      id: make<TaskId>()("apps/automation#mutation"),
      package: "apps/automation",
      run: { command: `node -e "process.exitCode=2"`, kind: "shell" },
    };
    try {
      // Act & Assert
      await expect(
        executor(mutation, new AbortController().signal),
      ).rejects.toThrow(`Command failed (2): ${label}`);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it.each([false, true])(
    "reports spawn errors and closes resources in CI=%s",
    async (ci) => {
      const directory = mkdtempSync(path.join(os.tmpdir(), "runner-process-"));
      const executor = createProcessExecutor(directory, directory, ci);
      const diagnostics = vi.fn<(evidence: CommandDiagnostics) => void>();
      vi.mocked(spawn).mockImplementationOnce(() => {
        const child = new ChildProcess();
        const error = Object.assign(new Error("spawn node ENOENT"), {
          code: "ENOENT",
        });
        queueMicrotask(() => {
          child.emit("error", error);
          child.emit("close", -2);
        });
        return child;
      });
      try {
        // Act & Assert
        await expect(
          executor(
            { ...task, package: "absent" },
            new AbortController().signal,
            diagnostics,
          ),
        ).rejects.toThrow("ENOENT");
        expect(diagnostics.mock.calls[0]?.[0].errorCode).toBe("ENOENT");
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    },
  );

  it("streams successful and failed CI commands without opening output logs", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "runner-process-"));
    const executor = createProcessExecutor(directory, directory, true);
    try {
      // Act & Assert
      await expect(
        executor(task, new AbortController().signal),
      ).resolves.toBeUndefined();
      await expect(
        executor(
          {
            ...task,
            run: { command: `node -e "process.exitCode=2"`, kind: "shell" },
          },
          new AbortController().signal,
        ),
      ).rejects.toThrow("Command failed (2)");
      expect(spawn).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining("setTimeout"),
        [],
        expect.objectContaining({ shell: true, windowsHide: true }),
      );
      expect(spawn).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining("process.exitCode=2"),
        [],
        expect.objectContaining({ shell: true, windowsHide: true }),
      );
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("surfaces log IO failures and cleans up the command", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "runner-process-"));
    const executor = createProcessExecutor(
      directory,
      path.join(directory, "absent"),
      false,
    );
    try {
      // Act & Assert
      await expect(
        executor(task, new AbortController().signal),
      ).rejects.toThrow("ENOENT");
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("reports owned-tree termination failures instead of hiding them", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "runner-process-"));
    const kill = vi.fn(() => true);
    vi.stubGlobal("process", { ...process, kill, platform: "win32" });
    vi.mocked(spawn).mockImplementation((file, args, options) => {
      if (file !== "taskkill") return mockSpawn(file, args, options, 12_345);
      const killer = new ChildProcess();
      queueMicrotask(() => killer.emit("close", 1));
      return killer;
    });
    const executor = createProcessExecutor(directory, directory, false);
    const controller = new AbortController();
    try {
      const execution = executor(task, controller.signal);
      controller.abort(new Error("cancel"));
      // Assert
      await expect(execution).rejects.toThrow("Task and cleanup failed");
      expect(kill).toHaveBeenCalledWith(12_345, 0);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it.each([false, true])(
    "cancels owned Windows commands and waits for closure in CI=%s",
    async (ci) => {
      const directory = mkdtempSync(path.join(os.tmpdir(), "runner-process-"));
      const executor = createProcessExecutor(directory, directory, ci);
      const controller = new AbortController();
      try {
        const execution = executor(task, controller.signal);
        controller.abort(new Error("cancel"));
        // Assert
        await expect(execution).rejects.toThrow("Cancelled task");
        expect(readdirSync(directory)).toEqual([]);
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    },
  );
});

registerProcessTerminationTests();
