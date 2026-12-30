import { ChildProcess, spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ignoredFiles } from "./cache-gitignore";

vi.mock(import("node:child_process"), async (importOriginal) => ({
  ...(await importOriginal()),
  spawn: vi.fn(),
}));

afterEach(() => {
  vi.mocked(spawn).mockReset();
});

const createChild = (): ChildProcess => {
  const child = new ChildProcess();
  Object.defineProperties(child, {
    stderr: { value: new PassThrough() },
    stdin: { value: new PassThrough() },
    stdout: { value: new PassThrough() },
  });
  vi.mocked(spawn).mockReturnValue(child);
  return child;
};

describe("Git ignore process", () => {
  it("returns ignored names from NUL-delimited Git output", async () => {
    // Arrange
    const child = createChild();

    // Act
    const result = ignoredFiles("repo", ["model file", "other"]);
    child.stdout?.emit("data", "model file\0");
    child.emit("close", 0);

    // Assert
    await expect(result).resolves.toEqual(new Set(["model file"]));
    expect(spawn).toHaveBeenCalledWith(
      "git",
      ["check-ignore", "--stdin", "-z"],
      { cwd: "repo", stdio: "pipe" },
    );
  });

  it("accepts a Git result with no ignored matches", async () => {
    // Arrange
    const child = createChild();

    // Act
    const result = ignoredFiles("repo", []);
    child.emit("close", 1);

    // Assert
    await expect(result).resolves.toEqual(new Set());
  });

  it("reports a failed write to Git even when Git exits successfully", async () => {
    // Arrange
    const child = createChild();

    // Act
    const result = ignoredFiles("repo", ["input"]);
    child.stdin?.emit("error", new Error("input pipe failed"));
    child.emit("close", 0);

    // Assert
    await expect(result).rejects.toThrow("input pipe failed");
  });

  it("reports failure to start Git", async () => {
    // Arrange
    const child = createChild();

    // Act
    const result = ignoredFiles("repo", ["input"]);
    child.emit("error", new Error("git unavailable"));

    // Assert
    await expect(result).rejects.toThrow("git unavailable");
  });

  it("reports Git's diagnostics on unsuccessful checks", async () => {
    // Arrange
    const child = createChild();

    // Act
    const result = ignoredFiles("repo", ["input"]);
    child.stderr?.emit("data", "not a working tree\n");
    child.emit("close", 128);

    // Assert
    await expect(result).rejects.toThrow(
      "Git ignore check failed: not a working tree",
    );
  });
});
