import { describe, expect, it } from "vitest";

import { parseArguments } from "./cli";

describe("command-line contract", () => {
  it("parses cache bypass without changing the selected entrypoint", () => {
    // Arrange & Act
    const result = parseArguments(["run", "validate", "--no-cache"]);
    // Assert
    expect(result.entrypoint).toBe("validate");
    expect(result.options.noCache).toBe(true);
    expect(parseArguments(["validate"]).options).not.toHaveProperty("noCache");
  });
  it.each([
    { args: ["build", "--keep-going"], expected: true },
    { args: ["build", "--no-keep-going"], expected: false },
    { args: ["build", "--keep-going", "--no-keep-going"], expected: false },
    { args: ["build", "--no-keep-going", "--keep-going"], expected: true },
  ])("parses keep-going override: $args", ({ args, expected }) => {
    // Arrange & Act
    const result = parseArguments(args);
    // Assert
    expect(result.options.keepGoing).toBe(expected);
  });
  it.each([
    { args: ["build", "--random"], expected: true },
    { args: ["build", "--no-random"], expected: false },
    { args: ["build", "--random", "--no-random"], expected: false },
    { args: ["build", "--no-random", "--random"], expected: true },
  ])("parses random order override: $args", ({ args, expected }) => {
    // Arrange & Act
    const result = parseArguments(args);
    // Assert
    expect(result.options.random).toBe(expected);
  });
  it.each([
    { args: ["run", "--", "--keep-going"], entrypoint: "--keep-going" },
    { args: ["run", "--", "--no-keep-going"], entrypoint: "--no-keep-going" },
    { args: ["run", "--", "--no-random"], entrypoint: "--no-random" },
  ])(
    "does not parse task names after -- as options: $entrypoint",
    ({ args, entrypoint }) => {
      // Arrange & Act
      const result = parseArguments(args);
      // Assert
      expect(result.entrypoint).toBe(entrypoint);
      expect(result.options).not.toHaveProperty("keepGoing");
      expect(result.options).not.toHaveProperty("random");
    },
  );
  it("accepts --scroll without changing execution options", () => {
    // Arrange & Act
    const result = parseArguments([
      "validate",
      "--scroll",
      "--collapse",
      "false",
      "--max-tasks",
      "1000",
    ]);
    // Assert
    expect(result.options).toEqual({
      collapse: false,
      maxTasks: 1000,
      scroll: true,
    });
  });
  it.each([1, 100, 250])("parses task-list limit %i", (maxTasks) => {
    // Arrange & Act
    const result = parseArguments([
      "validate",
      "--max-tasks",
      String(maxTasks),
    ]);
    // Assert
    expect(result.options.maxTasks).toBe(maxTasks);
  });
  it.each(["true", "false"])("parses --collapse %s", (value) => {
    // Arrange & Act
    const result = parseArguments(["build", "--collapse", value]);
    // Assert
    expect(result.options.collapse).toBe(value === "true");
  });
  it("parses entrypoints, package/config overrides, CI, and positive concurrency", () => {
    // Arrange & Act
    const result = parseArguments([
      "run",
      "build",
      "--config",
      "custom.json",
      "--package",
      "apps/web",
      "--ci",
      "--concurrency",
      "3",
    ]);
    // Assert
    expect(result).toEqual({
      entrypoint: "build",
      help: false,
      options: {
        ci: true,
        concurrency: 3,
        config: "custom.json",
        package: "apps/web",
        scroll: true,
      },
    });
    expect(parseArguments(["build"]).entrypoint).toBe("build");
    expect(parseArguments(["--help"]).help).toBe(true);
  });

  it.each([
    [],
    ["run"],
    ["one", "two"],
    ["build", "--concurrency", "0"],
    ["build", "--concurrency", "1.5"],
    ["build", "--concurrency", "oops"],
    ["build", "--collapse", "yes"],
    ["build", "--collapse"],
    ["build", "--max-tasks", "0"],
    ["build", "--max-tasks", "-1"],
    ["build", "--max-tasks", "1.5"],
    ["build", "--max-tasks", "oops"],
    ["build", "--max-tasks", "9007199254740992"],
    ["build", "--max-tasks"],
    ["--unknown"],
  ])("rejects invalid invocations %j", (...args) => {
    // Arrange & Act & Assert
    expect(() => parseArguments(args)).toThrow();
  });
});
