import { describe, expect, it } from "vitest";

import { CommandFailedError, nestedErrors } from "./execution-errors";

describe("nestedErrors", () => {
  it("yields a plain error and its cause chain", () => {
    // Arrange
    const cause = new Error("spawn failed");
    const wrapper = new Error("execution wrapper", { cause });
    // Act
    const errors = [...nestedErrors(wrapper)];
    // Assert
    expect(errors).toEqual([wrapper, cause]);
  });

  it("yields aggregate members depth-first", () => {
    // Arrange
    const first = new CommandFailedError("check", 1, "logs/check.log");
    const second = new Error("cleanup failed");
    const aggregate = new AggregateError([first, second], "combined");
    // Act
    const errors = [...nestedErrors(aggregate)];
    // Assert
    expect(errors).toEqual([aggregate, first, second]);
  });

  it("deduplicates members also reachable through the aggregate cause", () => {
    // Arrange
    const cleanup = new Error("cleanup failed");
    const aggregate = new AggregateError(
      [new Error("task failed"), cleanup],
      "combined",
      { cause: cleanup },
    );
    // Act
    const errors = [...nestedErrors(aggregate)];
    // Assert
    expect(errors).toHaveLength(3);
    expect(errors.filter((error) => error === cleanup)).toHaveLength(1);
  });

  it("terminates on cyclic causes", () => {
    // Arrange
    const first = new Error("first");
    const second = new Error("second", { cause: first });
    Object.defineProperty(first, "cause", { value: second });
    // Act
    const errors = [...nestedErrors(first)];
    // Assert
    expect(errors).toEqual([first, second]);
  });

  it("bounds nesting depth while still yielding the boundary error", () => {
    // Arrange
    let deepest = new Error("deepest");
    for (let index = 0; index < 12; index += 1)
      deepest = new Error(`wrapper ${String(index)}`, { cause: deepest });
    // Act
    const errors = [...nestedErrors(deepest)];
    // Assert
    expect(errors).toHaveLength(9);
    expect(errors.at(-1)).toBeInstanceOf(Error);
  });

  it("yields non-error rejection values", () => {
    // Arrange
    const value = "closed";
    // Act
    const errors = [...nestedErrors(value)];
    // Assert
    expect(errors).toEqual([value]);
  });
});
