import { make } from "ts-brand";

import type {
  CompiledTask,
  RunnerConfig,
  TaskDefinition,
  TaskId,
} from "./types";

import { resolveTaskReference, taskReference } from "./task-reference";

const taskId = make<TaskId>();

/**
 * Validate task definitions and compile the selected target graph.
 * @param config Version-2 configuration containing package task definitions.
 * @param target Local or qualified entrypoint reference.
 * @param priorityTargets Additional task references selected before the
 * entrypoint.
 * @returns Reachable tasks keyed by canonical task ID.
 * @example `compileGraph(config, "check", ["lint"])` adds `lint` before `check`.
 */
export function compileGraph(
  config: RunnerConfig,
  target: string,
  priorityTargets: readonly string[] = [],
): ReadonlyMap<TaskId, CompiledTask> {
  const graph = new Map<TaskId, CompiledTask>();
  const definitions = new Map<
    TaskId,
    { package: string; task: TaskDefinition }
  >();
  for (const [packagePath, tasks] of Object.entries(config.packages)) {
    for (const [name, task] of Object.entries(tasks)) {
      definitions.set(taskReference(packagePath, name), {
        package: packagePath,
        task,
      });
    }
  }
  const visiting: string[] = [];
  const visit = (name: string): void => {
    if (visiting.includes(name)) {
      throw new Error(
        `Circular task dependency: ${[...visiting, name].join(" -> ")}`,
      );
    }
    if (graph.has(taskId(name))) return;
    const definition = definitions.get(taskId(name));
    if (definition === undefined) throw new Error(`Unknown task: ${name}`);
    visiting.push(name);
    const ordering = (definition.task.dependsOn ?? []).map((reference) =>
      resolveTaskReference(definition.package, reference),
    );
    const members = (definition.task.subtasks ?? []).map((reference) =>
      resolveTaskReference(definition.package, reference),
    );
    const commandless = definition.task.run === undefined;
    if (config.version === 3) {
      if (commandless && ordering.length > 0)
        throw new Error(`Task ${name} dependsOn requires a run command`);
      if (!commandless && members.length > 0)
        throw new Error(`Task ${name} subtasks requires a commandless task`);
    } else if (members.length > 0) {
      throw new Error(`Task ${name} subtasks requires configuration version 3`);
    }
    const dependencies =
      commandless && config.version === 3 ? members : ordering;
    const references = new Set([...ordering, ...members]);
    for (const dependency of references) visit(dependency);
    visiting.pop();
    graph.set(taskId(name), {
      ...(definition.task.cache !== undefined && {
        cache: definition.task.cache,
      }),
      dependsOn: dependencies,
      id: taskId(name),
      package: definition.package,
      ...(definition.task.run !== undefined && { run: definition.task.run }),
    });
  };
  // Validate every definition, including targets outside the selected entrypoint.
  for (const name of definitions.keys()) visit(name);
  const targetId = resolveTaskReference(".", target);
  if (!graph.has(targetId)) throw new Error(`Unknown task: ${target}`);
  const selected = new Map<TaskId, CompiledTask>();
  const select = (name: TaskId): void => {
    if (selected.has(name)) return;
    const task = graph.get(name);
    if (task === undefined)
      throw new Error(`Compiled task is missing from graph: ${name}`);
    if (task.run === undefined)
      for (const dependency of task.dependsOn) select(dependency);
    selected.set(name, task);
  };
  for (const priorityTarget of priorityTargets)
    select(resolveTaskReference(".", priorityTarget));
  select(targetId);
  for (const [name, task] of selected) {
    selected.set(name, {
      ...task,
      dependsOn: task.dependsOn.filter((dependency) =>
        selected.has(dependency),
      ),
    });
  }
  return selected;
}
