import { describe, expect, it } from "vitest";

import type { RunnerConfig, TaskId } from "#root";

import { compileGraph } from "#root";

const id = (name: string): TaskId => name as TaskId;

describe("version-3 graph compilation", () => {
  it("selects groups through subtasks and orders commands with dependsOn", () => {
    // Arrange
    const workflow: RunnerConfig = {
      packages: {
        ".": {
          build: { run: { command: "tsc", kind: "shell" } },
          check: {
            dependsOn: ["build"],
            run: { kind: "npm", script: "check" },
          },
          validate: { subtasks: ["build", "check"] },
        },
      },
      version: 3,
    };
    // Act
    const graph = compileGraph(workflow, "validate");

    // Assert
    expect(graph.keys().toArray()).toEqual(["build", "check", "validate"]);
    expect(graph.get(id("check"))?.dependsOn).toEqual([id("build")]);
    expect(graph.get(id("validate"))?.dependsOn).toEqual([
      id("build"),
      id("check"),
    ]);
  });

  it("starts a command without selecting its ordering dependencies", () => {
    // Arrange
    const workflow: RunnerConfig = {
      packages: {
        ".": {
          build: {
            dependsOn: ["clean"],
            run: { command: "tsc", kind: "shell" },
          },
          clean: { run: { command: "rimraf dist", kind: "shell" } },
        },
      },
      version: 3,
    };
    // Act
    const graph = compileGraph(workflow, "build");

    // Assert
    expect(graph.keys().toArray()).toEqual(["build"]);
    expect(graph.get(id("build"))?.dependsOn).toEqual([]);
  });

  it("expands nested groups recursively, stopping at commands", () => {
    // Arrange
    const workflow: RunnerConfig = {
      packages: {
        ".": {
          all: { subtasks: ["lint", "test:all"] },
          lint: { run: { command: "eslint", kind: "shell" } },
          mutation: { run: { command: "stryker", kind: "shell" } },
          test: { run: { command: "vitest", kind: "shell" } },
          "test:all": { subtasks: ["test", "mutation"] },
        },
      },
      version: 3,
    };
    // Act
    const graph = compileGraph(workflow, "all");

    // Assert
    expect(graph.keys().toArray()).toEqual([
      "lint",
      "test",
      "mutation",
      "test:all",
      "all",
    ]);
  });

  it.each<{ config: RunnerConfig; error: string }>([
    {
      config: {
        packages: {
          ".": {
            build: { run: { command: "tsc", kind: "shell" } },
            check: { dependsOn: ["build"] },
          },
        },
        version: 3,
      },
      error: "Task check dependsOn requires a run command",
    },
    {
      config: {
        packages: {
          ".": {
            build: { run: { command: "tsc", kind: "shell" } },
            check: {
              run: { command: "vitest", kind: "shell" },
              subtasks: ["build"],
            },
          },
        },
        version: 3,
      },
      error: "Task check subtasks requires a commandless task",
    },
    {
      config: {
        packages: { ".": { build: {}, check: { subtasks: ["build"] } } },
        version: 2,
      },
      error: "Task check subtasks requires configuration version 3",
    },
  ])("rejects invalid task fields: $error", ({ config, error }) => {
    // Arrange & Act & Assert
    expect(() => compileGraph(config, "check")).toThrow(error);
  });
});
