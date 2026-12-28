import path from "node:path";
import { make } from "ts-brand";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CompiledTask, TaskId } from "../domain";

import { taskLogPath } from "./task-log";

const ESC = "\u{1B}";
const CJK_FILL_CHARACTER = "\u{754C}";
const task: CompiledTask = {
  dependsOn: [],
  id: make<TaskId>()("apps/automation#validation:test"),
  package: "apps/automation",
  run: { kind: "npm", script: "test" },
};

afterEach(() => vi.restoreAllMocks());

describe("task output paths", () => {
  it("names logs by a safe ISO timestamp, full workspace task, and PID", () => {
    // Arrange & Act
    const log = taskLogPath("logs", task);
    // Assert
    expect(path.dirname(log)).toBe("logs");
    expect(path.basename(log)).toMatch(
      new RegExp(
        String.raw`^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-apps-automation-test-${String(process.pid)}\.log$`,
      ),
    );
    expect(log).not.toContain("validation");
  });

  it("keeps colliding names unique even for concurrent executors and backwards clocks", () => {
    // Arrange
    vi.spyOn(Date, "now").mockReturnValue(0);
    // Act
    const first = taskLogPath("logs", task);
    const second = taskLogPath("logs", task);
    // Assert
    expect(first).not.toBe(second);
    expect(first < second).toBe(true);
  });

  it.each([
    { expected: "a-b-", name: `../../a\\b:*?"<>|${ESC}[2J\n` },
    { expected: "task-", name: "..." },
    { expected: "CON-", name: "CON" },
    { expected: "task-", name: CJK_FILL_CHARACTER.repeat(150) },
    { expected: "a".repeat(120) + "-", name: "a".repeat(250) },
  ])(
    "normalizes unsafe or oversized root task names: $expected",
    ({ expected, name }) => {
      // Arrange
      const definition: CompiledTask = {
        ...task,
        id: make<TaskId>()(name),
        package: ".",
        run: { command: "unused", kind: "shell" },
      };
      // Act
      const log = taskLogPath("logs", definition);
      // Assert
      expect(path.dirname(log)).toBe("logs");
      const fileName = path
        .basename(log)
        .replace(/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-/, "");
      expect(fileName.endsWith(`-${String(process.pid)}.log`)).toBe(true);
      expect(fileName.startsWith(expected)).toBe(true);
      expect(fileName).not.toMatch(/[<>:"/\\|?*\p{Cc}]/u);
    },
  );
});
