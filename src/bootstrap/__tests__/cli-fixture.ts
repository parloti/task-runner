import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Temporary package and config paths for an executable CLI test. */
export interface CliFixture {
  readonly config: string;
  readonly directory: string;
}

/**
 * Write a temporary package with a single unused `check` shell task.
 * @param prefix Temporary directory name prefix.
 * @returns Fixture directory and config path for CLI tests.
 * @example `createCliFixture("runner-cli-")` isolates one CLI scenario.
 */
export function createCliFixture(prefix: string): CliFixture {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix));
  writeFileSync(path.join(directory, "package.json"), "{}");
  const config = path.join(directory, "task-runner.json");
  writeFileSync(
    config,
    JSON.stringify({
      packages: {
        ".": { check: { run: { command: "unused", kind: "shell" } } },
      },
      version: 2,
    }),
  );
  return { config, directory };
}
