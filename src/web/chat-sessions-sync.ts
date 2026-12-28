export function resolveNextActive(
  list: readonly { id: string }[],
  current: string | null,
  pickActive: boolean,
  fallback: () => Promise<string | null>,
): Promise<string | null> {
  if (pickActive || (current !== null && !list.some((s) => s.id === current))) return fallback();
  return Promise.resolve(current);
}
