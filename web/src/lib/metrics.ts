export function averageBy<T>(
  values: readonly T[],
  select: (value: T) => number | null | undefined,
): number {
  let total = 0;
  let count = 0;

  for (const item of values) {
    const value = select(item);
    if (value == null || !Number.isFinite(value)) continue;
    total += value;
    count += 1;
  }

  return count === 0 ? 0 : total / count;
}

export function usagePercent(used: number, total: number): number {
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) {
    return 0;
  }

  return Math.min(100, Math.max(0, (used / total) * 100));
}
