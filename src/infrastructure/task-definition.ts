import type { Command, TaskDefinition } from "../domain";

import { resolveTaskReference, taskReference } from "../domain";
import { parseCacheDefinition } from "./cache-configuration";
import { knownKeys, object, strings, text } from "./configuration-values";

/**
 * Validate and normalize one package-local task definition.
 * @param packagePath Package containing the task.
 * @param taskName Local task name.
 * @param value Unknown task value from the configuration.
 * @param version Configuration version controlling field semantics.
 * @returns A validated task definition.
 * @example `parseTaskDefinition(".", "build", value, 3)` validates a root task.
 */
export function parseTaskDefinition(
  packagePath: string,
  taskName: string,
  value: unknown,
  version: 2 | 3,
): TaskDefinition {
  const id = taskReference(packagePath, taskName);
  const task = object(value, id);
  knownKeys(
    task,
    version === 3
      ? ["cache", "dependsOn", "run", "subtasks"]
      : ["cache", "dependsOn", "run"],
    `task ${id}`,
  );
  const references = (key: "dependsOn" | "subtasks"): string[] =>
    task[key] === undefined
      ? []
      : strings(task[key], key === "dependsOn" ? "dependencies" : key).map(
          (reference) => {
            resolveTaskReference(packagePath, reference);
            return reference;
          },
        );
  const dependencies = references("dependsOn");
  const subtasks = references("subtasks");
  const commandless = task["run"] === undefined;
  if (version === 3 && commandless && dependencies.length > 0)
    throw new Error(`Task ${id} dependsOn requires a run command`);
  if (version === 3 && !commandless && subtasks.length > 0)
    throw new Error(`Task ${id} subtasks requires a commandless task`);
  return {
    ...(task["cache"] !== undefined && {
      cache: parseCacheDefinition(task["cache"]),
    }),
    ...(dependencies.length > 0 && { dependsOn: dependencies }),
    ...(task["run"] !== undefined && { run: command(task["run"]) }),
    ...(subtasks.length > 0 && { subtasks }),
  };
}

/**
 * Validate and normalize an npm or shell command definition.
 * @param value Unknown command value from the configuration.
 * @returns A supported command definition.
 * @example `command({ kind: "shell", command: "node build.js" })` validates a shell command.
 */
function command(value: unknown): Command {
  const input = object(value, "command");
  if (input["kind"] === "shell")
    return { command: text(input["command"], "shell command"), kind: "shell" };
  if (input["kind"] !== "npm")
    throw new Error("Command kind must be npm or shell");
  if (input["optional"] !== undefined && typeof input["optional"] !== "boolean")
    throw new Error("optional must be boolean");
  return {
    kind: "npm",
    script: text(input["script"], "npm script"),
    ...(input["args"] !== undefined && {
      args: strings(input["args"], "npm args"),
    }),
    ...(input["optional"] !== undefined && { optional: input["optional"] }),
  };
}
