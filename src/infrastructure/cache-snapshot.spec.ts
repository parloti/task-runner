import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { snapshotFiles } from "./cache-snapshot";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true });
});

describe("cache file snapshots", () => {
  it("rejects matches that resolve outside the configuration root", async () => {
    // Arrange
    const parent = mkdtempSync(path.join(tmpdir(), "runner-snapshot-"));
    directories.push(parent);
    const root = path.join(parent, "project");
    mkdirSync(root);
    writeFileSync(path.join(parent, "outside.txt"), "outside");

    // Act & Assert
    await expect(snapshotFiles(root, ["../*.txt"])).rejects.toThrow(
      "outside the configuration root",
    );
  });

  it("uses Git ignore rules without excluding tracked files or negated matches", async () => {
    // Arrange
    const root = mkdtempSync(path.join(tmpdir(), "runner-gitignore-"));
    directories.push(root);
    execFileSync("git", ["init", "-q"], { cwd: root });
    mkdirSync(path.join(root, "data"));
    writeFileSync(
      path.join(root, "data", ".gitignore"),
      "*.gguf\n!keep.gguf\n",
    );
    const ignored = path.join(root, "data", ".download.gguf");
    const tracked = path.join(root, "data", "tracked.gguf");
    const retained = path.join(root, "data", "keep.gguf");
    for (const file of [ignored, tracked, retained]) writeFileSync(file, "one");
    execFileSync("git", ["add", "-f", "data/tracked.gguf"], { cwd: root });
    const first = await snapshotFiles(root, ["data/**/*"], [], true);

    // Act
    writeFileSync(ignored, "two");
    const ignoredChanged = await snapshotFiles(root, ["data/**/*"], [], true);
    writeFileSync(tracked, "two");
    const trackedChanged = await snapshotFiles(root, ["data/**/*"], [], true);
    writeFileSync(retained, "two");
    const retainedChanged = await snapshotFiles(root, ["data/**/*"], [], true);

    // Assert
    expect(ignoredChanged.digest).toBe(first.digest);
    expect(trackedChanged.digest).not.toBe(ignoredChanged.digest);
    expect(retainedChanged.digest).not.toBe(trackedChanged.digest);
  });

  it("reports Git errors when Git filtering is requested outside a working tree", async () => {
    // Arrange
    const root = mkdtempSync(path.join(tmpdir(), "runner-no-git-"));
    directories.push(root);
    writeFileSync(path.join(root, "input"), "input");

    // Act & Assert
    await expect(snapshotFiles(root, ["input"], [], true)).rejects.toThrow(
      "Git ignore check failed",
    );
  });

  it("hashes files across stream chunks", async () => {
    // Arrange
    const root = mkdtempSync(path.join(tmpdir(), "runner-stream-"));
    directories.push(root);
    const file = path.join(root, "input");
    writeFileSync(file, Buffer.alloc(256 * 1024, 1));
    const first = await snapshotFiles(root, ["input"]);
    const fileDigest = createHash("sha256")
      .update(Buffer.alloc(256 * 1024, 1))
      .digest("hex");
    const expected = createHash("sha256")
      .update(JSON.stringify(["input", fileDigest]))
      .digest("hex");

    // Act
    writeFileSync(file, Buffer.alloc(256 * 1024, 2));
    const changed = await snapshotFiles(root, ["input"]);

    // Assert
    expect(first.digest).toBe(expected);
    expect(changed.digest).not.toBe(first.digest);
  });
});
