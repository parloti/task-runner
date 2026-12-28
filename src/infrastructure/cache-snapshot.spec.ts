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
});
