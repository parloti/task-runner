import { describe, expect, it, vi } from "vitest";

const { parseArguments } = await vi.importActual<
  typeof import("../../src/presentation/cli")
>("../../src/presentation/cli");
const { formatInvocation } = await vi.importActual<
  typeof import("../../src/presentation/invocation")
>("../../src/presentation/invocation");

describe("CLI argument parsing", () => {
  it("parses entrypoints with and without the run prefix", () => {
    // Act & Assert
    expect(parseArguments(["run", "build"]).entrypoint).toBe("build");
    expect(parseArguments(["build"]).entrypoint).toBe("build");
    expect(parseArguments(["run", "build"]).help).toBe(false);
  });

  it("parses help flags without requiring an entrypoint", () => {
    // Act & Assert
    expect(parseArguments(["--help"])).toMatchObject({
      entrypoint: "",
      help: true,
    });
    expect(parseArguments(["-h", "ignored"])).toMatchObject({ help: true });
  });

  it.each([
    [["run"], "Usage: task-runner run"],
    [["run", "a", "b"], "Usage: task-runner run"],
    [[], "Usage: task-runner run"],
    [["check", "--concurrency", "abc"], "Concurrency must be"],
    [["check", "--concurrency", "0"], "Concurrency must be"],
    [["check", "--concurrency", "1.5"], "Concurrency must be"],
    [["check", "--collapse", "yes"], "Collapse must be"],
    [["check", "--max-tasks", "0"], "Max tasks must be"],
    [["check", "--max-tasks", "2.5"], "Max tasks must be"],
    [["check", "--bogus"], "Unknown option"],
  ])("rejects invalid arguments %#", (args, message) => {
    // Act & Assert
    expect(() => parseArguments(args)).toThrow(message);
  });

  it("maps every supported option to run options", () => {
    // Act
    const parsed = parseArguments([
      "run",
      "check",
      "--config",
      "custom.json",
      "--package",
      "apps/web",
      "--ci",
      "--concurrency",
      "auto",
      "--collapse",
      "false",
      "--max-tasks",
      "7",
      "--no-keep-going",
      "--no-random",
      "--no-cache",
      "--no-scroll",
    ]);
    // Assert
    expect(parsed.options).toMatchObject({
      ci: true,
      collapse: false,
      concurrency: "auto",
      config: "custom.json",
      keepGoing: false,
      maxTasks: 7,
      noCache: true,
      package: "apps/web",
      random: false,
      scroll: false,
    });
  });

  it("lets the last keep-going and random flag win", () => {
    // Act & Assert
    expect(
      parseArguments(["check", "--no-keep-going", "--keep-going"]).options
        .keepGoing,
    ).toBe(true);
    expect(
      parseArguments(["check", "--keep-going", "--no-keep-going"]).options
        .keepGoing,
    ).toBe(false);
    expect(
      parseArguments(["check", "--random", "--no-random"]).options.random,
    ).toBe(false);
    expect(
      parseArguments(["check", "--no-random", "--random"]).options.random,
    ).toBe(true);
    expect(
      parseArguments(["check", "--concurrency", "3"]).options,
    ).toMatchObject({ concurrency: 3 });
    expect(parseArguments(["check"]).options.scroll).toBe(true);
  });
});

describe("invocation formatting", () => {
  it("quotes arguments that need shell quoting", () => {
    // Act & Assert
    expect(formatInvocation(["run", "my task"], {})).toBe(
      'task-runner run "my task"',
    );
    expect(formatInvocation(["run", "check", "--flag=value"], {})).toBe(
      "task-runner run check --flag=value",
    );
  });

  it("rewrites matching npm lifecycle invocations", () => {
    // Arrange
    const environment = {
      npm_command: "run-script",
      npm_lifecycle_event: "check",
      npm_lifecycle_script: "task-runner run check --ci",
    };
    // Act & Assert
    expect(formatInvocation(["run", "check", "--ci"], environment)).toBe(
      "npm run check",
    );
    expect(
      formatInvocation(["run", "check", "--ci", "extra"], environment),
    ).toBe("npm run check -- extra");
    expect(
      formatInvocation(["run", "other"], {
        ...environment,
        npm_lifecycle_script: "task-runner run different",
      }),
    ).toBe("task-runner run other");
    expect(
      formatInvocation(["run", "check"], {
        ...environment,
        npm_command: "exec",
      }),
    ).toBe("task-runner run check");
  });
});
