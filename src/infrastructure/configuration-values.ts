/**
 * Reject properties that are outside a configuration object's contract.
 * @param value Object being checked.
 * @param allowed Property names accepted for this object.
 * @param label Context included in an unknown-property error.
 * @example `knownKeys(task, ["run"], "task build")` rejects undeclared fields.
 */
export function knownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown !== undefined)
    throw new Error(`Unknown property "${unknown}" in ${label}`);
}

/**
 * Require a non-array object at a configuration boundary.
 * @param value Unknown value to validate.
 * @param label Context included in a validation error.
 * @returns The value narrowed to a string-keyed object.
 * @example `object(parsed, "configuration")` checks the configuration root.
 */
export function object(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error(`Expected object: ${label}`);
  return value as Record<string, unknown>;
}

/**
 * Require an array containing only strings.
 * @param value Unknown value to validate.
 * @param label Context included in a validation error.
 * @returns A checked string array.
 * @example `strings(input["args"], "npm args")` validates command arguments.
 */
export function strings(value: unknown, label: string): string[] {
  if (!Array.isArray(value))
    throw new TypeError(`Expected string array: ${label}`);
  return value.map((item: unknown) => {
    if (typeof item !== "string")
      throw new TypeError(`Expected string: ${label}`);
    return item;
  });
}

/**
 * Require a non-empty string at a configuration boundary.
 * @param value Unknown value to validate.
 * @param label Context included in a validation error.
 * @returns The validated string.
 * @example `text(input["script"], "npm script")` validates a script name.
 */
export function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(`Expected non-empty string: ${label}`);
  return value;
}
