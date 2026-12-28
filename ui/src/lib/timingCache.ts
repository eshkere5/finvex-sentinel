/** Stage timings arrive only with the live verdict and are not persisted in the ledger. */
const timings = new Map<string, Record<string, number>>();

export function rememberTiming(verdictId: string, timing: Record<string, number>): void {
  timings.set(verdictId, timing);
  if (timings.size > 500) timings.delete(timings.keys().next().value as string);
}

export function getTiming(verdictId: string): Record<string, number> | undefined {
  return timings.get(verdictId);
}
