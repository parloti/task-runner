import { existsSync } from "node:fs";
import path from "node:path";

import type { RunnerConfig, RunnerDefaults, TaskDefinition } from "../domain";

import { knownKeys, object } from "./configuration-values";
import { parseTaskDefinition } from "./task-definition";

/**
 * Locate the nearest task-runner configuration or resolve an explicit path.
 * @param cwd Directory from which upward lookup begins.
 * @param explicit Optional configuration path relative to `cwd`.
 * @returns The absolute path to the configuration file.
 * @example `findConfiguration(process.cwd())` searches upward from the current directory.
 */
export function findConfiguration(cwd: string, explicit?: string): string {
  if (explicit !== undefined) return path.resolve(cwd, explicit);
  let directory = path.resolve(cwd);
  for (;;) {
    const candidate = path.join(directory, "task-runner.json");
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(directory);
    if (directory === parent)
      throw new Error(`No task-runner.json found from ${cwd}`);
    directory = parent;
  }
}

/**
 * Select the configured package that contains the current directory.
 * @param config Task-runner package configuration.
 * @param root Absolute configuration root directory.
 * @param cwd Absolute current working directory.
 * @returns The most specific matching package path.
 * @example `findPackage(config, root, process.cwd())` selects the current workspace.
 */
export function findPackage(
  config: RunnerConfig,
  root: string,
  cwd: string,
): string {
  const relative = path.relative(root, cwd).replaceAll("\\", "/");
  if (
    relative === ".." ||
    relative.startsWith("../") ||
    path.isAbsolute(relative)
  ) {
    throw new Error(
      `Working directory is outside the configuration root: ${cwd}`,
    );
  }
  const candidates = Object.keys(config.packages)
    .filter(
      (name) =>
        name === "." || relative === name || relative.startsWith(`${name}/`),
    )
    .toSorted((left, right) => right.length - left.length);
  const selected = candidates[0];
  if (selected === undefined)
    throw new Error(`Working directory has no configured package: ${cwd}`);
  return selected;
}

/**
 * Validate and normalize an unknown version-2 or version-3 task-runner
 * configuration.
 * @param value Parsed JSON value at the configuration boundary.
 * @returns A validated runner configuration.
 * @example `parseConfiguration(JSON.parse(source))` validates parsed JSON.
 */
export function parseConfiguration(value: unknown): RunnerConfig {
  const input = object(value, "configuration");
  const version = input["version"];
  if (version !== 2 && version !== 3)
    throw new Error("Unsupported configuration version; expected 2 or 3");
  knownKeys(
    input,
    ["$comment", "defaults", "packages", "version"],
    "configuration",
  );
  const comment = input["$comment"];
  if (comment !== undefined && typeof comment !== "string")
    throw new TypeError("Expected string: configuration $comment");
  const configDefaults =
    input["defaults"] === undefined
      ? undefined
      : parseDefaults(input["defaults"]);
  const packages: Record<
    string,
    Record<string, TaskDefinition>
  > = Object.fromEntries([]);
  const packageEntries = Object.entries(object(input["packages"], "packages"));
  for (const [name, item] of packageEntries) {
    if (
      name !== "." &&
      (!/^[^\\:#]+$/.test(name) ||
        name.startsWith("/") ||
        ["..", ".", ""].some((part) => name.split("/").includes(part)))
    ) {
      throw new Error(`Invalid relative package path: ${name}`);
    }
    const tasks: Record<string, TaskDefinition> = Object.fromEntries([]);
    const taskEntries = Object.entries(object(item, name));
    for (const [taskName, value] of taskEntries) {
      tasks[taskName] = parseTaskDefinition(name, taskName, value, version);
    }
    packages[name] = tasks;
  }
  return {
    ...(comment !== undefined && { $comment: comment }),
    ...(configDefaults !== undefined && { defaults: configDefaults }),
    packages,
    version,
  };
}

/**
 * Validate optional runtime and presentation defaults.
 * @param value Unknown defaults object from the configuration.
 * @returns Checked task-runner defaults.
 * @example `parseDefaults({ concurrency: "auto" })` validates an adaptive default.
 */
function parseDefaults(value: unknown): RunnerDefaults {
  const input = object(value, "defaults");
  knownKeys(
    input,
    [
      "ci",
      "collapse",
      "concurrency",
      "keepGoing",
      "maxTasks",
      "noCache",
      "random",
      "scroll",
    ],
    "defaults",
  );
  if (input["ci"] !== undefined && typeof input["ci"] !== "boolean")
    throw new TypeError("Expected boolean: defaults ci");
  if (input["collapse"] !== undefined && typeof input["collapse"] !== "boolean")
    throw new TypeError("Expected boolean: defaults collapse");
  if (
    input["keepGoing"] !== undefined &&
    typeof input["keepGoing"] !== "boolean"
  )
    throw new TypeError("Expected boolean: defaults keepGoing");
  if (input["noCache"] !== undefined && typeof input["noCache"] !== "boolean")
    throw new TypeError("Expected boolean: defaults noCache");
  if (input["random"] !== undefined && typeof input["random"] !== "boolean")
    throw new TypeError("Expected boolean: defaults random");
  if (input["scroll"] !== undefined && typeof input["scroll"] !== "boolean")
    throw new TypeError("Expected boolean: defaults scroll");
  const concurrency = input["concurrency"];
  if (
    concurrency !== undefined &&
    concurrency !== "auto" &&
    (typeof concurrency !== "number" ||
      !Number.isSafeInteger(concurrency) ||
      concurrency < 1)
  )
    throw new Error("Concurrency must be auto or a positive integer");
  if (
    input["maxTasks"] !== undefined &&
    (typeof input["maxTasks"] !== "number" ||
      !Number.isSafeInteger(input["maxTasks"]) ||
      input["maxTasks"] < 1)
  )
    throw new Error("Max tasks must be a positive integer");
  const ci = input["ci"];
  const collapse = input["collapse"];
  const keepGoing = input["keepGoing"];
  const maxTasks = input["maxTasks"];
  const noCache = input["noCache"];
  const random = input["random"];
  const scroll = input["scroll"];
  return {
    ...(ci !== undefined && { ci }),
    ...(collapse !== undefined && { collapse }),
    ...(concurrency !== undefined && { concurrency }),
    ...(keepGoing !== undefined && { keepGoing }),
    ...(maxTasks !== undefined && { maxTasks }),
    ...(noCache !== undefined && { noCache }),
    ...(random !== undefined && { random }),
    ...(scroll !== undefined && { scroll }),
  };
}
