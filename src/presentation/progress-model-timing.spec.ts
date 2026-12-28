import { stripVTControlCharacters } from "node:util";
import { make } from "ts-brand";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CompiledTask, TaskEvent, TaskId, TaskStatus } from "../domain";

import { ProgressModel } from "./progress-model";
import * as terminal from "./terminal-sequences";

const BRAILLE_280B = "\u{280B}";
const BRAILLE_2819 = "\u{2819}";
const id = make<TaskId>();
const task = (
  name: string,
  dependencies: string[] = [],
  command = true,
  packagePath = ".",
): CompiledTask => ({
  dependsOn: dependencies.map((dependency) => id(dependency)),
  id: id(name),
  package: packagePath,
  ...(command && { run: { kind: "npm", script: name } as const }),
});
const graphFor = (...tasks: CompiledTask[]) =>
  new Map(tasks.map((item) => [item.id, item]));
const event = (
  name: string,
  status: TaskStatus,
  durationMs?: number,
): TaskEvent => ({
  package: ".",
  status,
  taskId: id(name),
  ...(durationMs !== undefined && { durationMs }),
});

afterEach(() => vi.useRealTimers());

describe("nested progress model", () => {
  it.each(["blocked", "cancelled", "failed"] as const)(
    "freezes group duration on %s",
    (status) => {
      // Arrange
      vi.useFakeTimers();
      const model = new ProgressModel(
        graphFor(task("root", ["child"], false), task("child")),
        "root",
      );
      model.update(event("child", "running"));
      vi.advanceTimersByTime(1200);
      // Act
      model.update(event("root", status));
      vi.advanceTimersByTime(5000);
      // Assert
      expect(model.frame(0, { limit: 20 })).toContain("root (⧗ 1.2s, ∑ 1.2s)");
    },
  );

  it.each(["succeeded", "blocked", "cancelled"] as const)(
    "reports zero for a group that becomes %s without starting work",
    (status) => {
      // Arrange
      vi.useFakeTimers();
      const model = new ProgressModel(
        graphFor(task("empty", [], false)),
        "empty",
      );
      vi.advanceTimersByTime(2000);
      // Act
      model.update(event("empty", status));
      vi.advanceTimersByTime(2000);
      // Assert
      expect(model.frame(0, { limit: 20 })).toContain("empty (⧗ 0.0s, ∑ 0.0s)");
    },
  );

  it.each([
    ["pending", terminal.WHITE_SQUARE, 90],
    ["ready", terminal.RIGHT_ANGLE_QUOTATION_MARK, 33],
    ["running", BRAILLE_280B, 36],
    ["succeeded", terminal.CHECK_MARK, 32],
    ["failed", terminal.HEAVY_MULTIPLICATION_X, 31],
    ["blocked", terminal.WARNING, 33],
    ["cancelled", terminal.BLACK_SQUARE, 35],
  ] as const)(
    "styles %s with its own icon and color",
    (status, icon, color) => {
      // Arrange
      const model = new ProgressModel(graphFor(task("check")), "check");
      model.update(event("check", status, 100));
      // Act
      const colored = model.frame(0, {
        appearance: { color: true },
        limit: 20,
      });
      const uncolored = model.frame(0, {
        appearance: { color: false },
        limit: 20,
      });
      // Assert
      expect(colored).toContain(
        `${terminal.ESC}[${String(color)}m${icon}${terminal.ESC}[39m`,
      );
      expect(stripVTControlCharacters(colored)).toBe(uncolored);
      expect(uncolored).toBe(`${icon} check (0.1s)`);
    },
  );

  it("animates the dot spinner and preserves colors in height-limited nested output", () => {
    // Arrange
    const model = new ProgressModel(
      graphFor(
        task("root", ["idle", "active", "other"], false),
        task("idle"),
        task("active"),
        task("other"),
      ),
      "root",
    );
    model.update(event("active", "running", 0));
    // Act
    const frames = Array.from({ length: 11 }, (_, frame) =>
      model.frame(frame, { appearance: { color: true }, limit: 2 }),
    );
    // Assert
    expect(frames[0]).toContain(
      `${terminal.ESC}[36m${BRAILLE_280B}${terminal.ESC}[39m root`,
    );
    expect(frames[1]).toContain(
      `  ${terminal.ESC}[36m${BRAILLE_2819}${terminal.ESC}[39m active`,
    );
    expect(frames[0]).toContain("2 more tasks");
    expect(new Set(frames.slice(0, 10)).size).toBe(10);
    expect(frames[10]).toBe(frames[0]);
  });

  it("nests groups, orders command prerequisites, and displays shared work once", () => {
    // Arrange
    const model = new ProgressModel(
      graphFor(
        task("validate", ["build", "pack", "test"], false),
        task("build", ["compile"], false),
        task("compile", ["clean"]),
        task("clean"),
        task("pack", ["build"], false),
        task("test", [], true, "packages/lib"),
      ),
      "validate",
      false,
    );
    // Act
    const frame = model.frame(0, { limit: 30 });
    // Assert
    expect(frame).toBe(
      [
        ". validate",
        "  . build",
        "    . clean",
        "    . compile",
        "  . pack",
        "  . lib:test",
      ].join("\n"),
    );
  });

  it("reports zero command tasks for an empty group", () => {
    // Arrange
    const model = new ProgressModel(
      graphFor(task("group", [], false)),
      "group",
    );
    // Act
    model.update(event("group", "succeeded"));
    // Assert
    expect(model.summary()).toBe("Tasks: 0");
  });

  it("colors the presentation-only waiting status", () => {
    // Arrange
    const model = new ProgressModel(
      graphFor(
        task("group", ["first", "next"], false),
        task("first"),
        task("next"),
      ),
      "group",
      false,
    );
    model.update(event("first", "running"));
    model.update(event("first", "succeeded", 100));

    // Act
    const colored = model.frame(0, { appearance: { color: true }, limit: 20 });

    // Assert
    expect(colored).toContain(`${terminal.ESC}[33m…${terminal.ESC}[39m group`);
  });
});
