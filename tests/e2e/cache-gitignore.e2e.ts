import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { runTasks } from "#root";

describe("Git-aware cache", () => {
  it("reuses filtered inputs and honors source changes and forced runs", async () => {
    // Arrange
    const root = mkdtempSync(path.join(tmpdir(), "runner-git-cache-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: root });
      mkdirSync(path.join(root, "src"));
      writeFileSync(path.join(root, ".gitignore"), "src/ignored.gguf\n");
      const ignored = path.join(root, "src", "ignored.gguf");
      const input = path.join(root, "src", "input.ts");
      writeFileSync(ignored, "first");
      writeFileSync(input, "first");
      writeFileSync(
        path.join(root, "task-runner.json"),
        JSON.stringify({
          packages: {
            ".": {
              check: {
                cache: { gitignore: true, inputs: ["src/**/*"] },
                run: { command: 'node -e "process.exit(0)"', kind: "shell" },
              },
            },
          },
          version: 3,
        }),
      );
      vi.stubEnv("CI", "");
      const execute = (noCache = false) =>
        runTasks("check", { cwd: root, noCache });
      const first = await execute();

      // Act
      writeFileSync(ignored, "second");
      const unchanged = await execute();
      writeFileSync(input, "changed");
      const changed = await execute();
      const forced = await execute(true);

      // Assert
      expect(
        [first, unchanged, changed, forced].every((run) => run.success),
      ).toBe(true);
      expect(unchanged.states.values().toArray()).toEqual(["cached"]);
      expect(changed.states.values().toArray()).toEqual(["succeeded"]);
      expect(forced.states.values().toArray()).toEqual(["succeeded"]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, {
        force: true,
        maxRetries: 10,
        recursive: true,
        retryDelay: 100,
      });
    }
  }, 30_000);
});
