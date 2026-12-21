import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { RunnerConfig } from "#root";

import { runTasks } from "#root";

describe("runtime task selection", () => {
  it.each([
    {
      expected: ["lib:mutation", "app:mutation"],
      scope: ".",
      target: "mutation",
    },
    { expected: ["app:mutation"], scope: ".", target: "mutation:app" },
    { expected: ["app:mutation"], scope: "app", target: "mutation" },
    { expected: ["app:test", "app:mutation"], scope: ".", target: "test:all" },
  ])(
    "starts $scope/$target at its selected commands",
    async ({ expected, scope, target }) => {
      // Arrange
      const directory = mkdtempSync(
        path.join(os.tmpdir(), "runner-selection-"),
      );
      const config: RunnerConfig = {
        packages: {
          ".": {
            mutation: {
              dependsOn: ["mutation:app", "mutation:lib", "mutation:app"],
            },
            "mutation:app": { dependsOn: ["app#mutation"] },
            "mutation:lib": { dependsOn: ["lib#mutation"] },
            "test:all": { dependsOn: ["app#mutation", "app#test"] },
          },
          app: {
            mutation: {
              dependsOn: ["test", "lib#mutation"],
              run: { kind: "npm", script: "mutation" },
            },
            test: { run: { kind: "npm", script: "test" } },
          },
          lib: {
            mutation: {
              dependsOn: ["test"],
              run: { kind: "npm", script: "mutation" },
            },
            test: { run: { kind: "npm", script: "test" } },
          },
        },
        version: 2,
      };
      writeFileSync(
        path.join(directory, "task-runner.json"),
        JSON.stringify(config),
      );
      writeFileSync(
        path.join(directory, "package.json"),
        JSON.stringify({ name: "root" }),
      );
      for (const name of ["app", "lib"]) {
        const packageDirectory = path.join(directory, name);
        mkdirSync(packageDirectory);
        const scripts = Object.fromEntries(
          ["test", "mutation"].map((task) => [
            task,
            String.raw`node -e "require('node:fs').appendFileSync('../commands.log','${name}:${task}\n')"`,
          ]),
        );
        writeFileSync(
          path.join(packageDirectory, "package.json"),
          JSON.stringify({ name, scripts }),
        );
      }
      try {
        // Act
        const result = await runTasks(target, {
          concurrency: 4,
          cwd: directory,
          package: scope,
        });

        // Assert
        expect(result.errors).toEqual([]);
        expect(result.success).toBe(true);
        expect(
          readFileSync(path.join(directory, "commands.log"), "utf8")
            .trim()
            .split("\n"),
        ).toEqual(expected);
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    },
  );

  it("runs version-3 groups through subtasks and orders commands with dependsOn", async () => {
    // Arrange
    const directory = mkdtempSync(path.join(os.tmpdir(), "runner-selection-"));
    const config: RunnerConfig = {
      packages: {
        ".": {
          check: {
            dependsOn: ["compile"],
            run: { kind: "npm", script: "check" },
          },
          compile: { run: { kind: "npm", script: "compile" } },
          validate: { subtasks: ["compile", "check"] },
        },
      },
      version: 3,
    };
    writeFileSync(
      path.join(directory, "task-runner.json"),
      JSON.stringify(config),
    );
    const scripts = Object.fromEntries(
      ["compile", "check"].map((task) => [
        task,
        String.raw`node -e "require('node:fs').appendFileSync('commands.log','${task}\n')"`,
      ]),
    );
    writeFileSync(
      path.join(directory, "package.json"),
      JSON.stringify({ name: "root", scripts }),
    );
    try {
      // Act: a direct command starts alone; the group then runs both in order.
      const direct = await runTasks("check", { cwd: directory });
      const grouped = await runTasks("validate", { cwd: directory });

      // Assert
      expect(direct.errors).toEqual([]);
      expect(direct.success).toBe(true);
      expect(grouped.errors).toEqual([]);
      expect(grouped.success).toBe(true);
      expect(
        readFileSync(path.join(directory, "commands.log"), "utf8")
          .trim()
          .split("\n"),
      ).toEqual(["check", "compile", "check"]);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});
