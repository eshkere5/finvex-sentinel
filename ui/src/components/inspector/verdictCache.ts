import type { Verdict } from './types';

const verdictCache = new Map<string, Verdict>();

export const cacheVerdicts = (items: Verdict[]): void => items.forEach(v => verdictCache.set(v.id, v));

export const getCachedVerdict = (id: string): Verdict | undefined => verdictCache.get(id);
