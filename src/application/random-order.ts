/**
 * Return a random permutation of the supplied items.
 * @param items Items to order randomly.
 * @returns The same items in random order.
 * @example `randomOrder(tasks)` shuffles ready-task admission order.
 */
export function randomOrder<T>(items: readonly T[]): T[] {
  const ordered = [...items];
  for (let index = ordered.length - 1; index > 0; index--) {
    const swap = Math.floor(Math.random() * (index + 1));
    const item = ordered[index] as T;
    ordered[index] = ordered[swap] as T;
    ordered[swap] = item;
  }
  return ordered;
}
