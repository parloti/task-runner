import type { TaskId } from "./types";

export class CommandFailedError extends Error {
  constructor(
    readonly label: string,
    readonly code: number | undefined,
    readonly logPath?: string,
    readonly signal?: string,
    readonly taskId?: TaskId,
  ) {
    super(
      `Command failed (${signal ?? String(code)}): ${label}${logPath === undefined ? "" : `\nLog: ${logPath}`}`,
    );
  }
}

export class TaskCancelledError extends Error {
  constructor(label: string) {
    super(`Cancelled task: ${label}`);
  }
}

/** Maximum aggregate and cause nesting inspected for nested failures. */
const MAX_NESTED_ERROR_DEPTH = 8;

/**
 * Yield an error followed by its aggregate members and causes.
 * @param error Error or rejection value to inspect.
 * @yields {unknown} Each nested error once in depth-first order.
 * @returns Bounded, deduplicated traversal of nested errors.
 * @example `[...nestedErrors(aggregate)]` lists each original failure once.
 */
export function* nestedErrors(
  error: unknown,
): Generator<unknown, void, undefined> {
  const seen = new Set<unknown>();

  /**
   * Visit one error node and its nested members and cause.
   * @param value Error or rejection value to visit.
   * @param depth Current nesting depth.
   * @yields {unknown} The value once, then each reachable nested error.
   * @example `visit(error, 0)` starts a bounded traversal.
   */
  function* visit(
    value: unknown,
    depth: number,
  ): Generator<unknown, void, undefined> {
    if (seen.has(value)) return;
    seen.add(value);
    yield value;
    if (depth >= MAX_NESTED_ERROR_DEPTH) return;
    if (value instanceof AggregateError) {
      for (const nested of value.errors) yield* visit(nested, depth + 1);
    }
    if (value instanceof Error && value.cause !== undefined)
      yield* visit(value.cause, depth + 1);
  }
  yield* visit(error, 0);
}

/**
 * Convert a process boundary rejection to an Error while keeping its cause.
 * @param value Unknown rejection reason supplied by an executor.
 * @returns The original Error or a wrapper Error with the rejection as cause.
 * @example `normalizeExecutionError("closed")` keeps the value in `cause`.
 */
export function normalizeExecutionError(value: unknown): Error {
  return value instanceof Error
    ? value
    : new Error(String(value), { cause: value });
}
